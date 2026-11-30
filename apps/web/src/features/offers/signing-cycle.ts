import "server-only";

import { and, eq, inArray, ne } from "drizzle-orm";

import {
  db,
  documents,
  offers,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What the caller still has to do after the transaction committed. */
export type VoidedSigningCycle = {
  /** The DocuSeal submission to archive at the provider, if there is one. */
  providerSubmissionId: string | null;
  /** The local envelope that was voided, when one was still in flight. */
  envelopeId: string | null;
};

const IN_FLIGHT_ENVELOPE_STATUSES = ["sent", "delivered"];

/**
 * Close the signing cycle of an offer inside the caller's transaction: the
 * envelope is voided, recipients who have not signed are voided, and the offer
 * letter document stops showing "pending signature". Used whenever an offer
 * leaves the `sent` state without the candidate's signature (manual decision,
 * withdrawal, expiry, a terms edit).
 *
 * The provider call is not made here (it must never run while rows are
 * locked): archive `providerSubmissionId` with `revokeProviderSubmission` after the
 * transaction commits.
 */
export async function voidOfferSigningCycle(
  tx: Tx,
  input: { workspaceId: string; offerId: string; reason: string },
): Promise<VoidedSigningCycle> {
  const [offer] = await tx
    .select({
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
    })
    .from(offers)
    .where(
      and(eq(offers.workspaceId, input.workspaceId), eq(offers.id, input.offerId)),
    )
    .limit(1);
  if (!offer) return { providerSubmissionId: null, envelopeId: null };

  const isNative = offer.esignSubmissionId?.startsWith("native:") ?? false;
  const providerSubmissionId =
    offer.esignSubmissionId && !isNative ? offer.esignSubmissionId : null;
  if (!offer.signatureEnvelopeRefId) {
    return { providerSubmissionId, envelopeId: null };
  }

  const now = new Date();
  const [envelope] = await tx
    .update(signatureEnvelopes)
    .set({
      status: "voided",
      voidedAt: now,
      voidReason: input.reason,
      lastEventAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.id, offer.signatureEnvelopeRefId),
        inArray(signatureEnvelopes.status, IN_FLIGHT_ENVELOPE_STATUSES),
      ),
    )
    .returning({ id: signatureEnvelopes.id });
  if (!envelope) return { providerSubmissionId, envelopeId: null };

  await tx
    .update(signatureRecipients)
    .set({ status: "voided", updatedAt: now })
    .where(
      and(
        eq(signatureRecipients.workspaceId, input.workspaceId),
        eq(signatureRecipients.envelopeId, envelope.id),
        ne(signatureRecipients.status, "signed"),
      ),
    );

  // Native letters go back to unsigned so a regenerated request can use the
  // same file; provider-managed ones follow the DocuSeal mapping (voided is a
  // declined signature).
  await tx
    .update(documents)
    .set(
      isNative
        ? {
            signatureStatus: "unsigned",
            signatureProvider: null,
            signatureEnvelopeId: null,
            signatureEnvelopeRefId: null,
            signatureUrl: null,
            expiresAt: null,
            updatedAt: now,
          }
        : { signatureStatus: "declined", updatedAt: now },
    )
    .where(
      and(
        eq(documents.workspaceId, input.workspaceId),
        eq(documents.signatureEnvelopeRefId, envelope.id),
        eq(documents.signatureStatus, "pending"),
      ),
    );

  await tx.insert(signatureEvents).values({
    workspaceId: input.workspaceId,
    envelopeId: envelope.id,
    eventKey: `offer:${input.offerId}:voided:${envelope.id}`,
    eventType: "voided",
    generatedAt: now,
    payload: { offerId: input.offerId, reason: input.reason },
    processedAt: now,
  });

  return { providerSubmissionId, envelopeId: envelope.id };
}
