import "server-only";

import { and, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";

import { db, offers, signatureEnvelopes, signatureEvents } from "@harly/db";

import {
  answersForSubmissions,
  archiveSubmission,
  DocusealNotFoundError,
  freshEsignContext,
  getSubmission,
  type DocusealSubmission,
  type EsignConfigLike,
} from "@/lib/esign/client";
import {
  canAdvanceSignatureEnvelope,
  signatureEnvelopeStatusForEvent,
  signatureEventForProviderStatus,
  signatureReconcileDelayMs,
} from "@/lib/esign/signature-state";
import { syncDocumentsForEnvelope } from "@/lib/esign/webhook-sync";
import { applyOfferSignatureOutcome } from "@/features/offers/signature-decision";
import { persistSignedDocumentForEnvelope } from "@/lib/esign/signed-artifact";
import { failureRetryDelayMs } from "@/lib/esign/reconcile-backoff";
import { createLogger } from "@/lib/logger";

/**
 * Bring one DocuSeal envelope in line with the provider. Run by the
 * reconciliation cron and, for a signed offer whose webhook is late, by the
 * candidate portal.
 */

const LOCK_MS = 2 * 60 * 1000;
/** Shortest gap between two checks of one envelope asked for by the portal. */
const ON_DEMAND_GAP_MS = 2_000;

const log = createLogger("cron-esign-reconciliation");

function toDateOrNull(value: string | undefined | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dueEnvelopeCondition(now: Date) {
  return and(
    eq(signatureEnvelopes.provider, "docuseal"),
    inArray(signatureEnvelopes.status, [
      "sent",
      "delivered",
      "completed",
      "declined",
      "voided",
    ]),
    or(
      isNull(signatureEnvelopes.nextReconcileAt),
      lte(signatureEnvelopes.nextReconcileAt, now),
    ),
    or(
      isNull(signatureEnvelopes.reconcileLockedUntil),
      lt(signatureEnvelopes.reconcileLockedUntil, now),
    ),
  );
}

export async function claimEnvelope(
  envelope: typeof signatureEnvelopes.$inferSelect,
  now: Date,
) {
  const [claimed] = await db
    .update(signatureEnvelopes)
    .set({ reconcileLockedUntil: new Date(now.getTime() + LOCK_MS), updatedAt: now })
    .where(and(eq(signatureEnvelopes.id, envelope.id), dueEnvelopeCondition(now)))
    .returning({ id: signatureEnvelopes.id });
  return Boolean(claimed);
}

async function finishEnvelope(input: {
  envelopeId: string;
  attempts: number;
  now: Date;
  nextAt: Date;
  error?: string | null;
}) {
  await db
    .update(signatureEnvelopes)
    .set({
      lastReconciledAt: input.now,
      nextReconcileAt: input.nextAt,
      reconcileLockedUntil: null,
      reconcileAttempts: input.attempts,
      reconcileError: input.error ?? null,
      updatedAt: input.now,
    })
    .where(eq(signatureEnvelopes.id, input.envelopeId));
}

type Envelope = typeof signatureEnvelopes.$inferSelect;

/** Nobody can sign it any more at the provider. */
function isClosedAtProvider(remote: DocusealSubmission) {
  return Boolean(remote.archived_at) || ["archived", "expired", "voided"].includes(remote.status ?? "");
}

function isSignedAtProvider(remote: DocusealSubmission) {
  return remote.status === "completed" || Boolean(remote.completed_at);
}

/** A request DocuSeal no longer has cannot come back: look again rarely. */
const GONE_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The provider's view of the request. For one voided in Harly, a submission
 * deleted there counts as closed there.
 */
async function providerState(ctx: EsignConfigLike, envelope: Envelope) {
  try {
    return { remote: await getSubmission(ctx, envelope.providerEnvelopeId), gone: false };
  } catch (error) {
    if (!(error instanceof DocusealNotFoundError)) throw error;
    const [local] = await db
      .select({ status: signatureEnvelopes.status })
      .from(signatureEnvelopes)
      .where(eq(signatureEnvelopes.id, envelope.id));
    if (local?.status !== "voided" || !(await answersForSubmissions(ctx))) throw error;
    const remote: DocusealSubmission = { id: Number(envelope.providerEnvelopeId), status: "archived", submitters: [] };
    return { remote, gone: true };
  }
}

/** The offer outcome of a finished signature, when an offer is still waiting. */
async function applyToOffer(
  envelope: Envelope,
  remote: DocusealSubmission,
  decision: "accepted" | "declined",
  eventId: string | null,
) {
  const [offer] = await db
    .select({ id: offers.id, status: offers.status })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, envelope.workspaceId),
        or(
          eq(offers.signatureEnvelopeRefId, envelope.id),
          eq(offers.esignSubmissionId, envelope.providerEnvelopeId),
        ),
      ),
    )
    .limit(1);
  if (offer?.status !== "sent") return;
  const submitterDeclineReason = remote.submitters.find((s) => s.decline_reason)?.decline_reason ?? null;
  // The signing moment decides expiry; a signature the offer cannot
  // take is recorded and the recruiter notified, not retried forever.
  const outcome = await applyOfferSignatureOutcome({
    workspaceId: envelope.workspaceId,
    offerId: offer.id,
    decision,
    source: "reconciliation",
    signedAt: decision === "accepted" ? toDateOrNull(remote.completed_at) : toDateOrNull(remote.submitters.find((s) => s.declined_at)?.declined_at),
    declineReason: submitterDeclineReason,
  });
  if (!outcome.applied && eventId) {
    await db
      .update(signatureEvents)
      .set({ processingError: `Not applied: ${outcome.reason}` })
      .where(eq(signatureEvents.id, eventId));
  }
}

/**
 * Save the signed copy of a voided request, once: a copy an admin deletes later
 * stays deleted.
 */
async function saveLateSignature(envelope: Envelope) {
  const eventKey = `late-signature:${envelope.id}`;
  const [done] = await db
    .select({ id: signatureEvents.id })
    .from(signatureEvents)
    .where(and(eq(signatureEvents.workspaceId, envelope.workspaceId), eq(signatureEvents.eventKey, eventKey)));
  if (done) return;
  const saved = await persistSignedDocumentForEnvelope(envelope.workspaceId, envelope.providerEnvelopeId, envelope.id, "reconciliation");
  if (!saved) {
    log.warn({ submissionId: envelope.providerEnvelopeId }, "a voided request was signed; the signed copy is only at DocuSeal");
    return;
  }
  const now = new Date();
  await db
    .insert(signatureEvents)
    .values({
      workspaceId: envelope.workspaceId,
      envelopeId: envelope.id,
      eventKey,
      eventType: "late_signature_saved",
      generatedAt: now,
      payload: { documentId: saved },
      processedAt: now,
    })
    .onConflictDoNothing();
}

/**
 * A request voided in Harly (or already known as withdrawn). The provider's
 * status never flows back into the documents: an open request is archived
 * there, and a signature that got in first is saved, because a signed document
 * is evidence of an agreement. Throws to be retried.
 */
async function settleVoidedEnvelope(
  ctx: EsignConfigLike,
  envelope: Envelope,
  remote: DocusealSubmission,
  eventId: string | null,
) {
  const submissionId = envelope.providerEnvelopeId;
  let state = remote;
  if (!isSignedAtProvider(state) && !isClosedAtProvider(state) && state.status !== "declined") {
    try {
      await archiveSubmission(ctx, submissionId);
    } catch (error) {
      state = await getSubmission(ctx, submissionId);
      if (!isClosedAtProvider(state) && !isSignedAtProvider(state)) throw error;
    }
    // It may have been signed while the archive was on its way.
    state = await getSubmission(ctx, submissionId);
  }
  if (isSignedAtProvider(state)) {
    await saveLateSignature(envelope);
    await applyToOffer(envelope, state, "accepted", eventId);
  } else if (isClosedAtProvider(state)) {
    // Releases what waited for the request; documents of a voided one stay as they are.
    await syncDocumentsForEnvelope({
      workspaceId: envelope.workspaceId,
      envelopeId: submissionId,
      signatureEnvelopeId: envelope.id,
      signatureStatus: "declined",
      actorId: null,
      source: "reconciliation",
    });
  }
}

export async function reconcileEnvelope(
  envelope: Envelope,
  options: { onDemand?: boolean } = {},
) {
  const now = new Date();
  // A candidate waiting on the page must not push the cron's backoff out.
  let attempts = envelope.reconcileAttempts + (options.onDemand ? 0 : 1);
  try {
    const ctx = await freshEsignContext(envelope.workspaceId);
    if (!ctx) throw new Error("DocuSeal connection is unavailable.");
    const { remote, gone } = await providerState(ctx, envelope);

    const eventName = signatureEventForProviderStatus(remote.status);
    const nextStatus = signatureEnvelopeStatusForEvent(eventName ?? "");
    const generatedAt = toDateOrNull(remote.completed_at) ?? now;
    const eventKey = ["reconcile", envelope.id, remote.status ?? "unknown", remote.completed_at ?? ""].join(":");

    const [recorded] = await db
      .insert(signatureEvents)
      .values({
        workspaceId: envelope.workspaceId,
        envelopeId: envelope.id,
        eventKey,
        eventType: `reconciliation:${remote.status ?? "unknown"}`,
        generatedAt,
        retryCount: attempts,
        payload: {
          source: "esign-reconciliation",
          provider: envelope.provider,
          providerEnvelopeId: envelope.providerEnvelopeId,
          status: remote.status ?? null,
          completedAt: remote.completed_at ?? null,
        },
      })
      .onConflictDoNothing()
      .returning({ id: signatureEvents.id });
    let reconciliationEventId = recorded?.id ?? null;
    if (!reconciliationEventId) {
      const [existingEvent] = await db
        .select({ id: signatureEvents.id })
        .from(signatureEvents)
        .where(and(eq(signatureEvents.workspaceId, envelope.workspaceId), eq(signatureEvents.eventKey, eventKey)))
        .limit(1);
      reconciliationEventId = existingEvent?.id ?? null;
    }

    // Read again: it may have been voided since it was claimed.
    const [local] = await db
      .select({ status: signatureEnvelopes.status })
      .from(signatureEnvelopes)
      .where(eq(signatureEnvelopes.id, envelope.id))
      .limit(1);
    if (!local) throw new Error("Signature envelope disappeared during reconciliation.");
    let nextCheck = signatureReconcileDelayMs(remote.status);

    if (local.status === "voided") {
      await settleVoidedEnvelope(ctx, envelope, remote, reconciliationEventId);
      // Nothing left to chase; the count is of consecutive failures.
      attempts = 0;
      nextCheck = gone ? GONE_RECHECK_MS : signatureReconcileDelayMs("archived");
    } else if (nextStatus) {
      await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ status: signatureEnvelopes.status })
          .from(signatureEnvelopes)
          .where(eq(signatureEnvelopes.id, envelope.id))
          .for("update")
          .limit(1);
        if (!current) throw new Error("Signature envelope disappeared during reconciliation.");
        const values: Partial<typeof signatureEnvelopes.$inferInsert> = {
          lastEventAt: generatedAt,
          lastEventKey: eventKey,
          updatedAt: now,
        };
        if (canAdvanceSignatureEnvelope(current.status, nextStatus)) {
          values.status = nextStatus;
          if (nextStatus === "sent") values.sentAt = generatedAt;
          if (nextStatus === "delivered") values.deliveredAt = generatedAt;
          if (nextStatus === "completed") values.completedAt = generatedAt;
          if (nextStatus === "declined") values.declinedAt = generatedAt;
          if (nextStatus === "voided") values.voidedAt = generatedAt;
        }
        await tx.update(signatureEnvelopes).set(values).where(eq(signatureEnvelopes.id, envelope.id));
      });

      const signatureStatus =
        nextStatus === "completed"
          ? "signed"
          : nextStatus === "declined" || nextStatus === "voided"
            ? "declined"
            : "pending";
      await syncDocumentsForEnvelope({
        workspaceId: envelope.workspaceId,
        envelopeId: envelope.providerEnvelopeId,
        signatureEnvelopeId: envelope.id,
        signatureStatus,
        actorId: null,
        source: "reconciliation",
      });

      if (nextStatus === "completed" || nextStatus === "declined") {
        await applyToOffer(envelope, remote, nextStatus === "completed" ? "accepted" : "declined", reconciliationEventId);
      }
    }

    if (reconciliationEventId) {
      await db
        .update(signatureEvents)
        .set({ processedAt: new Date(), processingError: null })
        .where(eq(signatureEvents.id, reconciliationEventId));
    }
    await finishEnvelope({
      envelopeId: envelope.id,
      attempts,
      now,
      nextAt: new Date(now.getTime() + nextCheck),
    });
    return "succeeded" as const;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown reconciliation error.";
    await finishEnvelope({
      envelopeId: envelope.id,
      attempts,
      now,
      nextAt: new Date(now.getTime() + failureRetryDelayMs(attempts)),
      error: message,
    });
    log.error({ error, submissionId: envelope.providerEnvelopeId }, "DocuSeal reconciliation failed");
    return "failed" as const;
  }
}

/**
 * Reconcile one envelope now, whatever its schedule. Does nothing while another
 * worker holds it or when it was checked a moment ago.
 */
export async function reconcileEnvelopeNow(workspaceId: string, envelopeId: string): Promise<void> {
  const now = new Date();
  const [claimed] = await db
    .update(signatureEnvelopes)
    .set({ reconcileLockedUntil: new Date(now.getTime() + LOCK_MS), updatedAt: now })
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, workspaceId),
        eq(signatureEnvelopes.id, envelopeId),
        eq(signatureEnvelopes.provider, "docuseal"),
        or(
          isNull(signatureEnvelopes.reconcileLockedUntil),
          lt(signatureEnvelopes.reconcileLockedUntil, now),
        ),
        or(
          isNull(signatureEnvelopes.lastReconciledAt),
          lt(signatureEnvelopes.lastReconciledAt, new Date(now.getTime() - ON_DEMAND_GAP_MS)),
        ),
      ),
    )
    .returning();
  if (claimed) await reconcileEnvelope(claimed, { onDemand: true });
}
