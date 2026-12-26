import "server-only";

import { and, eq } from "drizzle-orm";

import { db, signatureEnvelopes, signatureRecipients } from "@harly/db";

import { freshEsignContext, getSubmission, type DocusealSubmission } from "@/lib/esign/client";
import { createLogger } from "@/lib/logger";

/**
 * Whether the candidate has already signed a DocuSeal offer. The offer stays
 * "sent" until the webhook or reconciliation applies the signature, and in that
 * window the candidate must not be able to sign again or decline. Native
 * signing needs none of this: it commits the signature and the acceptance
 * together.
 */

export type OfferSignatureState = "signed" | "unsigned" | "unknown";

type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True when our own records say this envelope was signed. */
export async function hasRecordedSignature(
  workspaceId: string,
  envelopeId: string,
  database: Database = db,
): Promise<boolean> {
  const [envelope] = await database
    .select({ status: signatureEnvelopes.status })
    .from(signatureEnvelopes)
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, workspaceId),
        eq(signatureEnvelopes.id, envelopeId),
      ),
    )
    .limit(1);
  if (envelope?.status === "completed") return true;
  const [signer] = await database
    .select({ id: signatureRecipients.id })
    .from(signatureRecipients)
    .where(
      and(
        eq(signatureRecipients.workspaceId, workspaceId),
        eq(signatureRecipients.envelopeId, envelopeId),
        eq(signatureRecipients.status, "completed"),
      ),
    )
    .limit(1);
  return Boolean(signer);
}

export function submissionIsSigned(submission: DocusealSubmission): boolean {
  return (
    submission.status?.toLowerCase() === "completed" ||
    submission.submitters.some((signer) => signer.status?.toLowerCase() === "completed")
  );
}

/** Keep what the provider told us, so the next page load knows it too. */
export async function recordSignature(workspaceId: string, envelopeId: string): Promise<void> {
  await db
    .update(signatureRecipients)
    .set({ status: "completed", signedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(signatureRecipients.workspaceId, workspaceId),
        eq(signatureRecipients.envelopeId, envelopeId),
      ),
    );
}

/** Ask our records first, then DocuSeal. "unknown" means it could not answer. */
export async function readOfferSignatureState(
  workspaceId: string,
  offer: { id: string; esignSubmissionId: string | null; signatureEnvelopeRefId: string | null },
): Promise<OfferSignatureState> {
  const { esignSubmissionId, signatureEnvelopeRefId: envelopeId } = offer;
  if (!esignSubmissionId || esignSubmissionId.startsWith("native:")) return "unsigned";
  if (envelopeId && (await hasRecordedSignature(workspaceId, envelopeId))) return "signed";
  const ctx = await freshEsignContext(workspaceId);
  // Disconnected: nothing can be signed there any more, or be verified.
  if (!ctx) return "unsigned";
  try {
    const submission = await getSubmission(ctx, esignSubmissionId);
    if (!submissionIsSigned(submission)) return "unsigned";
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("DocuSeal API 404")) return "unsigned";
    createLogger("esign-offer-signature-state").warn(
      { error, offerId: offer.id },
      "could not ask DocuSeal whether the offer was signed",
    );
    return "unknown";
  }
  if (envelopeId) await recordSignature(workspaceId, envelopeId);
  return "signed";
}
