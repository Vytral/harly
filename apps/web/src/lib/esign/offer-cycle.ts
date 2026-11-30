import "server-only";

import { and, eq } from "drizzle-orm";

import { db, documentAssociations, offers, signatureEnvelopes } from "@harly/db";

import { voidOfferSigningCycle } from "@/features/offers/signing-cycle";
import { archiveSubmissionIdempotent, freshEsignContext } from "@/lib/esign/client";
import { createLogger } from "@/lib/logger";

const log = createLogger("esign-offer-cycle");

/** `documentAssociations.targetType` of the offer letter itself. */
export const OFFER_LETTER_TARGET_TYPE = "offer_letter";
/** A letter that was replaced by a newer one; kept so history is not lost. */
const SUPERSEDED_LETTER_TARGET_TYPE = "offer_letter_superseded";

/**
 * Archive a DocuSeal submission at the provider. Never called inside a
 * transaction: it is an HTTP request. Returns false when the provider could
 * not be reached; the local envelope is then flagged for the reconciliation
 * cron to retry.
 */
export async function revokeProviderSubmission(input: {
  workspaceId: string;
  submissionId: string | null;
  envelopeId?: string | null;
}): Promise<boolean> {
  if (!input.submissionId || input.submissionId.startsWith("native:")) return true;
  let archived = false;
  try {
    const ctx = await freshEsignContext(input.workspaceId);
    archived = ctx ? await archiveSubmissionIdempotent(ctx, input.submissionId) : false;
  } catch (error) {
    log.error({ error, submissionId: input.submissionId }, "could not archive the DocuSeal submission");
  }
  if (!archived && input.envelopeId) {
    await db
      .update(signatureEnvelopes)
      .set({
        reconcileError: "The DocuSeal submission is still open and will be archived again.",
        nextReconcileAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(signatureEnvelopes.workspaceId, input.workspaceId),
          eq(signatureEnvelopes.id, input.envelopeId),
        ),
      );
  }
  return archived;
}

/**
 * Throw away the letter and any signature request generated from older terms,
 * so the next send builds both from the current ones. The offer keeps no
 * pointer to the old letter; a native letter file stays attached to the offer
 * history as superseded.
 */
export async function discardOfferLetter(input: {
  workspaceId: string;
  offerId: string;
  reason: string;
}): Promise<{ providerRevoked: boolean }> {
  const cycle = await db.transaction(async (tx) => {
    await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.workspaceId, input.workspaceId), eq(offers.id, input.offerId)))
      .for("update");
    const voided = await voidOfferSigningCycle(tx, input);
    await tx
      .update(documentAssociations)
      .set({ targetType: SUPERSEDED_LETTER_TARGET_TYPE })
      .where(
        and(
          eq(documentAssociations.workspaceId, input.workspaceId),
          eq(documentAssociations.targetType, OFFER_LETTER_TARGET_TYPE),
          eq(documentAssociations.targetId, input.offerId),
        ),
      );
    await tx
      .update(offers)
      .set({
        esignSubmissionId: null,
        signatureEnvelopeRefId: null,
        letterTermsHash: null,
        updatedAt: new Date(),
      })
      .where(and(eq(offers.workspaceId, input.workspaceId), eq(offers.id, input.offerId)));
    return voided;
  });
  const providerRevoked = await revokeProviderSubmission({
    workspaceId: input.workspaceId,
    submissionId: cycle.providerSubmissionId,
    envelopeId: cycle.envelopeId,
  });
  return { providerRevoked };
}
