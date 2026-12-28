import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { activityEvents, db, offerApprovals, offers } from "@harly/db";

import { settleOfferRequests } from "@/features/candidate-requests/state";
import { archiveProviderSubmission, revokeProviderSubmission } from "@/lib/esign/offer-cycle";
import { OPEN_OFFER_STATUSES } from "./shared";
import { voidOfferSigningCycle } from "./signing-cycle";
import { createLogger } from "@/lib/logger";
import { persistOfferEvent, publishOfferEvents, type PersistedOfferEvent } from "./events";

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
  /** The local envelope that was voided, flagged for retry if the archive fails. */
  esignEnvelopeId: string | null;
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

/**
 * Close every open (draft or sent) offer of an application that is being
 * rejected, withdrawn or hired outside the offer-acceptance flow, or whose
 * candidate was hired for another position.
 *
 * Per offer, inside the caller's transaction:
 *  - the offer becomes `withdrawn` and records `decidedAt`;
 *  - a pending approval request is cancelled;
 *  - its signing cycle is closed with `voidOfferSigningCycle` (the same code
 *    as withdrawing the offer by hand): envelope and unsigned recipients
 *    voided, the letter no longer "pending signature";
 *  - an `offer.withdrawn` activity entry records why.
 *
 * DocuSeal submissions live outside the database. With
 * `signingRevocation: "immediate"` they are archived before the transaction
 * commits and a failure throws `OfferSigningRevocationError`, so a live signing
 * link is never left behind a withdrawn offer. With `"deferred"` the caller
 * must call `revokeClosedOfferSigning` after its transaction commits; use it
 * where the outcome must not depend on a provider (a candidate already signed
 * elsewhere). Whatever the mode, call `revokeClosedOfferSigning` after commit:
 * it also publishes the `offer.withdrawn` events persisted here.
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
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.applicationId, input.applicationId),
        inArray(offers.status, [...OPEN_OFFER_STATUSES]),
      ),
    )
    .for("update");
  if (open.length === 0) return [];

  const now = new Date();
  const openIds = open.map((offer) => offer.id);
  const withdrawnRows = await tx
    .update(offers)
    .set({ status: "withdrawn", decidedAt: now, updatedAt: now })
    .where(
      and(eq(offers.workspaceId, input.workspaceId), inArray(offers.id, openIds)),
    )
    .returning();
  await tx
    .update(offerApprovals)
    .set({ status: "cancelled", decidedAt: now, updatedAt: now })
    .where(
      and(
        eq(offerApprovals.workspaceId, input.workspaceId),
        inArray(offerApprovals.offerId, openIds),
        eq(offerApprovals.status, "pending"),
      ),
    );

  await settleOfferRequests(tx, {
    workspaceId: input.workspaceId,
    offerIds: openIds,
    change: "withdrawn",
    actorUserId: input.actorId,
  });

  const closed: ClosedOffer[] = [];
  for (const offer of open) {
    const cycle = await voidOfferSigningCycle(tx, {
      workspaceId: input.workspaceId,
      offerId: offer.id,
      reason: input.reason,
    });
    if (
      input.signingRevocation === "immediate" &&
      !(await archiveProviderSubmission({
        workspaceId: input.workspaceId,
        submissionId: cycle.providerSubmissionId,
      }))
    ) {
      throw new OfferSigningRevocationError(offer.id);
    }
    closed.push({
      id: offer.id,
      applicationId: input.applicationId,
      title: offer.title,
      previousStatus: offer.status === "sent" ? "sent" : "draft",
      esignSubmissionId: cycle.providerSubmissionId,
      esignEnvelopeId: cycle.envelopeId,
      event: await persistOfferEvent(tx, "offer.withdrawn", withdrawnRows.find((row) => row.id === offer.id)!, {
        actorUserId: input.actorId,
        extra: { reason: input.reason },
      }),
    });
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

  return closed;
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
  await publishOfferEvents(input.closedOffers.map((offer) => offer.event)).catch((error) =>
    log.error({ error }, "offer.withdrawn follow-up failed after commit"),
  );
  const failed: ClosedOffer[] = [];
  for (const offer of input.closedOffers) {
    if (!offer.esignSubmissionId) continue;
    const revoked = await revokeProviderSubmission({
      workspaceId: input.workspaceId,
      submissionId: offer.esignSubmissionId,
      envelopeId: offer.esignEnvelopeId,
    });
    if (!revoked) failed.push(offer);
  }
  if (failed.length > 0) {
    log.warn(
      { offerIds: failed.map((offer) => offer.id) },
      "withdrawn offers still have an active signature request at the provider",
    );
  }
  return failed;
}
