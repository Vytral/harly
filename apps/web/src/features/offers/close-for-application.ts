import "server-only";

import { and, eq, inArray, notInArray, or } from "drizzle-orm";

import {
  activityEvents,
  db,
  documents,
  offers,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";

import { revokeOfferSigning } from "@/lib/esign/offer-signing";
import { persistOfferEvent, publishOfferEvents, type PersistedOfferEvent } from "./events";
import { createLogger } from "@/lib/logger";

const log = createLogger("offers-close");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Why an application's open offers were closed without the candidate deciding. */
export type OfferClosureReason =
  | "application_rejected"
  | "application_withdrawn"
  | "application_hired"
  | "hired_for_another_role";

/** One offer that was closed, with what is needed to finish revoking it. */
export type ClosedOffer = {
  id: string;
  applicationId: string;
  title: string;
  previousStatus: "draft" | "sent";
  /** DocuSeal submission to archive; null for email-only and native offers. */
  esignSubmissionId: string | null;
  /** The `offer.withdrawn` event, published by `revokeClosedOfferSigning` after commit. */
  event: PersistedOfferEvent;
};

/** The provider refused to archive a signing request, so the offer stays open. */
export class OfferSigningRevocationError extends Error {
  readonly code = "offerSigningRevocationFailed";
  constructor(readonly offerId: string) {
    super(
      "The signature request for an open offer could not be revoked, so the offer is still active. Try again, or withdraw the offer first.",
    );
    this.name = "OfferSigningRevocationError";
  }
}

const SETTLED_ENVELOPE_STATUSES = ["completed", "declined", "voided"];

function needsProviderRevocation(offer: {
  status: string;
  esignSubmissionId: string | null;
}): offer is { status: string; esignSubmissionId: string } {
  return (
    offer.status === "sent" &&
    Boolean(offer.esignSubmissionId) &&
    !offer.esignSubmissionId?.startsWith("native:")
  );
}

/**
 * Close every open (draft or sent) offer of an application that is being
 * rejected, withdrawn or hired outside the offer-acceptance flow, or whose
 * candidate was hired for another position.
 *
 * Per offer, inside the caller's transaction:
 *  - the offer becomes `withdrawn` and records `decidedAt`;
 *  - its signature envelope is voided: recipients who have not signed are
 *    marked voided (signed rows keep their evidence), the envelope gets a void
 *    reason, and the offer letter document returns to `unsigned`;
 *  - an `offer.withdrawn` activity entry records why.
 *
 * DocuSeal submissions live outside the database. With
 * `signingRevocation: "immediate"` they are archived before the offer is
 * marked withdrawn and a failure throws `OfferSigningRevocationError`, so a
 * live signing link is never left behind a withdrawn offer (the same rule as
 * withdrawing the offer by hand). With `"deferred"` the caller must call
 * `revokeClosedOfferSigning` after its transaction commits; use it where the
 * outcome must not depend on a provider (a candidate already signed elsewhere).
 * Whatever the mode, call `revokeClosedOfferSigning` after commit: it also
 * publishes the `offer.withdrawn` events persisted here.
 *
 * The candidate is not emailed: the rejection email, or the fact that they
 * were hired, already explains what happened to the offer.
 */
export async function closeOffersForApplication(
  tx: Tx,
  input: {
    workspaceId: string;
    applicationId: string;
    actorId: string | null;
    reason: OfferClosureReason;
    signingRevocation: "immediate" | "deferred";
  },
): Promise<ClosedOffer[]> {
  const open = await tx
    .select({
      id: offers.id,
      title: offers.title,
      status: offers.status,
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.applicationId, input.applicationId),
        or(eq(offers.status, "draft"), eq(offers.status, "sent")),
      ),
    )
    .for("update");
  if (open.length === 0) return [];

  if (input.signingRevocation === "immediate") {
    for (const offer of open) {
      if (!needsProviderRevocation(offer)) continue;
      const revoked = await revokeOfferSigning({
        workspaceId: input.workspaceId,
        esignSubmissionId: offer.esignSubmissionId,
      });
      if (!revoked) throw new OfferSigningRevocationError(offer.id);
    }
  }

  const now = new Date();
  const withdrawnRows = await tx
    .update(offers)
    .set({ status: "withdrawn", decidedAt: now, updatedAt: now })
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        inArray(
          offers.id,
          open.map((offer) => offer.id),
        ),
      ),
    )
    .returning();
  const events = new Map<string, PersistedOfferEvent>();
  for (const row of withdrawnRows) {
    events.set(
      row.id,
      await persistOfferEvent(tx, "offer.withdrawn", row, {
        actorUserId: input.actorId,
        extra: { reason: input.reason },
      }),
    );
  }

  for (const offer of open) {
    if (offer.signatureEnvelopeRefId) {
      await voidOfferEnvelope(tx, {
        workspaceId: input.workspaceId,
        envelopeId: offer.signatureEnvelopeRefId,
        offerId: offer.id,
        reason: input.reason,
        now,
      });
    }
  }

  await tx.insert(activityEvents).values(
    open.map((offer) => ({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      entityType: "application" as const,
      entityId: input.applicationId,
      type: "offer.withdrawn",
      metadata: {
        title: offer.title,
        offerId: offer.id,
        reason: input.reason,
      },
    })),
  );

  return open.map((offer) => ({
    id: offer.id,
    applicationId: input.applicationId,
    title: offer.title,
    previousStatus: offer.status === "sent" ? ("sent" as const) : ("draft" as const),
    esignSubmissionId: needsProviderRevocation(offer)
      ? offer.esignSubmissionId
      : null,
    event: events.get(offer.id)!,
  }));
}

async function voidOfferEnvelope(
  tx: Tx,
  input: {
    workspaceId: string;
    envelopeId: string;
    offerId: string;
    reason: OfferClosureReason;
    now: Date;
  },
): Promise<void> {
  const [envelope] = await tx
    .update(signatureEnvelopes)
    .set({
      status: "voided",
      voidedAt: input.now,
      voidReason: input.reason,
      lastEventAt: input.now,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.id, input.envelopeId),
        notInArray(signatureEnvelopes.status, SETTLED_ENVELOPE_STATUSES),
      ),
    )
    .returning({
      id: signatureEnvelopes.id,
      provider: signatureEnvelopes.provider,
    });
  // Already completed, declined or voided: nothing left to cancel.
  if (!envelope) return;

  // Signers who already signed keep their status and timestamp as evidence.
  await tx
    .update(signatureRecipients)
    .set({ status: "voided", updatedAt: input.now })
    .where(
      and(
        eq(signatureRecipients.workspaceId, input.workspaceId),
        eq(signatureRecipients.envelopeId, envelope.id),
        notInArray(signatureRecipients.status, ["signed", "declined", "voided"]),
      ),
    );

  await tx
    .update(documents)
    .set({
      signatureStatus: "unsigned",
      signatureProvider: null,
      signatureEnvelopeId: null,
      signatureEnvelopeRefId: null,
      signatureUrl: null,
      expiresAt: null,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(documents.workspaceId, input.workspaceId),
        eq(documents.signatureEnvelopeRefId, envelope.id),
        eq(documents.signatureStatus, "pending"),
      ),
    );

  await tx
    .insert(signatureEvents)
    .values({
      workspaceId: input.workspaceId,
      envelopeId: envelope.id,
      eventKey: `${envelope.provider}:${envelope.id}:voided`,
      eventType: "voided",
      generatedAt: input.now,
      payload: { offerId: input.offerId, reason: input.reason },
      processedAt: input.now,
    })
    .onConflictDoNothing();
}

/**
 * Archive the DocuSeal submissions of offers closed with
 * `signingRevocation: "deferred"`, after the transaction committed. A provider
 * failure is logged, never thrown: the offers are already withdrawn here, and
 * a completion webhook for a withdrawn offer is rejected by the conditional
 * offer transition. Returns the offers whose submission could not be archived.
 */
export async function revokeClosedOfferSigning(input: {
  workspaceId: string;
  closedOffers: readonly ClosedOffer[];
}): Promise<ClosedOffer[]> {
  // The offers are withdrawn and committed: tell realtime, webhooks and
  // automations before the (slower, fallible) provider call.
  await publishOfferEvents(input.closedOffers.map((offer) => offer.event)).catch(
    (error) => log.error({ error }, "offer.withdrawn follow-up failed after commit"),
  );
  const failed: ClosedOffer[] = [];
  for (const offer of input.closedOffers) {
    if (!offer.esignSubmissionId) continue;
    try {
      const revoked = await revokeOfferSigning({
        workspaceId: input.workspaceId,
        esignSubmissionId: offer.esignSubmissionId,
      });
      if (!revoked) failed.push(offer);
    } catch (error) {
      log.error(
        { error, offerId: offer.id },
        "closed offer's signature request could not be archived",
      );
      failed.push(offer);
    }
  }
  if (failed.length > 0) {
    log.warn(
      { offerIds: failed.map((offer) => offer.id) },
      "withdrawn offers still have an active signature request at the provider",
    );
  }
  return failed;
}
