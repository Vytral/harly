import "server-only";

import {
  and,
  eq,
  exists,
  getTableColumns,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidates,
  db,
  emailOutbox,
  jobs,
  offerApprovals,
  offers,
  type Offer,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { settleOfferRequests } from "@/features/candidate-requests/state";
import { createLocalizedPortalNotification } from "@/features/portal/notify";
import { getWorkspaceEmailSender } from "@/lib/email";
import { offerSendOutcomeMessage } from "@/lib/email/delivery-warning";
import {
  offerEmailDedupeKey,
  offerExtendedEmailDedupeKey,
} from "@/lib/email/dedupe-keys";
import {
  enqueueEmailOutbox,
  processEmailOutbox,
} from "@/lib/email/outbox-processor";
import { getWorkspaceEsignStatus } from "@/lib/esign/config";
import { isSignableNativeFieldsSnapshot } from "@/lib/esign/native/fields";
import {
  ensureNativeOfferEnvelope,
  getOrCreateNativeOfferDocument,
} from "@/lib/esign/native/offer-signing";
import { DocusealEditionError } from "@/lib/esign/client";
import { createOfferEnvelope } from "@/lib/esign/offer-signing";
import { revokeProviderSubmission } from "@/lib/esign/offer-cycle";
import { createLogger } from "@/lib/logger";
import { hasPendingApproval, workspaceRequiresOfferApproval } from "./approval-policy";
import { persistOfferEvent, publishOfferEvents } from "./events";
import {
  applyOfferDecision,
  completeOfferDecision,
  type OfferDecision,
  type OfferDecisionResult,
} from "./decision";
import {
  getOfferRecipient,
  hashOfferTerms,
  offerHasExpired,
  serializeOfferTermsSnapshot,
  snapshotOfferTerms,
} from "./core";
import {
  OPEN_OFFER_STATUSES,
  type OfferDeclineReasonCode,
  type OfferDecisionSource,
} from "./shared";
import { voidOfferSigningCycle } from "./signing-cycle";

const log = createLogger("offers");

type Database = typeof db;
export type OfferRecord = Offer & { updatedAtVersion: string };

export type OfferLifecycleErrorCode =
  | "offerNotFound"
  | "notDraft"
  | "notSent"
  | "expired"
  | "applicationNotActive"
  | "applicationNotFound"
  | "candidateNoEmail"
  | "signingSetupFailed"
  | "signingEditionUnsupported"
  | "letterFailed"
  | "signatureFieldRequired"
  | "approvalRequired"
  | "approvalPending"
  | "cannotWithdraw"
  | "offerChanged"
  | "deliveryFailed";

/** A business rule that refuses a lifecycle step. Callers map `code` to copy. */
export class OfferLifecycleError extends Error {
  constructor(
    readonly code: OfferLifecycleErrorCode,
    /** Already-localised detail (delivery failures only). */
    readonly detail?: string,
  ) {
    super(detail ?? code);
  }
}

/**
 * A workspace-scoped offer row, only when the candidate, job and application
 * it points at are all alive and agree with each other.
 */
export async function getOfferRecord(
  workspaceId: string,
  offerId: string,
  database: Database = db,
): Promise<OfferRecord | null> {
  const [row] = await database
    .select({
      ...getTableColumns(offers),
      updatedAtVersion: sql<string>`${offers.updatedAt}::text`,
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.id, offerId),
        exists(
          database
            .select({ id: applications.id })
            .from(applications)
            .where(
              and(
                eq(applications.workspaceId, workspaceId),
                eq(applications.id, offers.applicationId),
                eq(applications.candidateId, offers.candidateId),
                eq(applications.jobId, offers.jobId),
              ),
            ),
        ),
        exists(
          database
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.workspaceId, workspaceId),
                eq(candidates.id, offers.candidateId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
        exists(
          database
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.workspaceId, workspaceId),
                eq(jobs.id, offers.jobId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** True while a send for this offer is queued or being delivered. */
export async function hasSendInFlight(
  workspaceId: string,
  offerId: string,
  database: Database = db,
): Promise<boolean> {
  const [row] = await database
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, workspaceId),
        eq(emailOutbox.kind, "offer.extended"),
        or(eq(emailOutbox.status, "pending"), eq(emailOutbox.status, "processing")),
        sql`${emailOutbox.payload}->>'offerId' = ${offerId}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

export type SendOfferResult = {
  offer: OfferRecord;
  /** `manual`: no email provider is configured, the recruiter shares the link. */
  delivery: "email" | "manual";
};

/**
 * draft -> sent. The only send path: dashboard, REST, MCP and workflows all
 * come through here, so they check the same rules and leave the same traces.
 *
 *  1. The offer must be a draft with a live deadline on an active application,
 *     and the workspace's approval policy must be satisfied for its CURRENT
 *     terms.
 *  2. The letter and signature request are (re)generated from the current
 *     terms when the channel needs one.
 *  3. Delivery goes through the durable outbox; the worker flips the offer to
 *     `sent` only after the provider accepted the email. Without any email
 *     provider the offer is marked sent directly (the portal shows it).
 */
export async function sendOfferNow(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  workflowEffectId?: string;
  database?: Database;
}): Promise<SendOfferResult> {
  const database = input.database ?? db;
  const { workspaceId, actorUserId } = input;
  const offer = await getOfferRecord(workspaceId, input.offerId, database);
  if (!offer) throw new OfferLifecycleError("offerNotFound");
  if (offer.status !== "draft") throw new OfferLifecycleError("notDraft");
  if (await hasPendingApproval(workspaceId, offer.id, database)) {
    throw new OfferLifecycleError("approvalPending");
  }
  if (offerHasExpired(offer.expiresAt)) throw new OfferLifecycleError("expired");

  const [application] = await database
    .select({ status: applications.status })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.id, offer.applicationId),
      ),
    )
    .limit(1);
  if (!application || application.status !== "active") {
    throw new OfferLifecycleError("applicationNotActive");
  }

  const recipient = await getOfferRecipient(workspaceId, offer.candidateId);
  if (!recipient?.email) throw new OfferLifecycleError("candidateNoEmail");

  if (await workspaceRequiresOfferApproval(workspaceId, database)) {
    if (offer.approvedTermsHash !== hashOfferTerms(offer)) {
      throw new OfferLifecycleError("approvalRequired");
    }
  }

  await prepareOfferSigning(workspaceId, offer);

  const emailSender = await getWorkspaceEmailSender(workspaceId, actorUserId);
  if (!emailSender) {
    const sentEvent = await database.transaction(async (tx) => {
      const [transitioned] = await tx
        .update(offers)
        .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(offers.workspaceId, workspaceId),
            eq(offers.id, offer.id),
            eq(offers.status, "draft"),
          ),
        )
        .returning();
      if (!transitioned) return null;
      await tx.insert(activityEvents).values({
        workspaceId,
        actorId: actorUserId,
        entityType: "application",
        entityId: offer.applicationId,
        type: "offer.sent",
        metadata: { title: offer.title, delivery: "manual" },
      });
      return persistOfferEvent(tx, "offer.sent", transitioned, { actorUserId });
    });
    if (sentEvent) {
      await notifyCandidateOfferSent(workspaceId, offer);
      await publishOfferEvents([sentEvent]).catch((error) =>
        log.error({ error, offerId: offer.id }, "offer.sent follow-up failed after commit"),
      );
    }
    return { offer: await reload(workspaceId, offer.id, database), delivery: "manual" };
  }

  // The key is the offer and its terms (or the workflow effect), so a double
  // send reuses the same row instead of duplicating deliveries and events.
  const terms = serializeOfferTermsSnapshot(snapshotOfferTerms(offer));
  const outboxId = await enqueueEmailOutbox(
    workspaceId,
    "offer.extended",
    { offerId: offer.id, actorId: actorUserId, terms },
    input.workflowEffectId ??
      offerExtendedEmailDedupeKey({ offerId: offer.id, terms }),
    actorUserId,
    database,
    { resetTerminal: true },
  );
  await processEmailOutbox({ ids: [outboxId], database });

  const [delivery] = await database
    .select({ status: emailOutbox.status })
    .from(emailOutbox)
    .where(eq(emailOutbox.id, outboxId))
    .limit(1);
  if (delivery?.status !== "sent") {
    throw new OfferLifecycleError(
      "deliveryFailed",
      offerSendOutcomeMessage(
        delivery?.status ?? "missing",
        await getTranslations("server.emailDelivery"),
      ),
    );
  }

  await notifyCandidateOfferSent(workspaceId, offer);
  return { offer: await reload(workspaceId, offer.id, database), delivery: "email" };
}

async function reload(workspaceId: string, offerId: string, database: Database) {
  const row = await getOfferRecord(workspaceId, offerId, database);
  if (!row) throw new OfferLifecycleError("offerNotFound");
  return row;
}

/** Why DocuSeal could not create a signature request, as a lifecycle code. */
export function signingFailureCode(error: unknown): OfferLifecycleErrorCode {
  return error instanceof DocusealEditionError
    ? "signingEditionUnsupported"
    : "signingSetupFailed";
}

/**
 * Make sure the signature request for the workspace's channel exists and is
 * built from the offer's current terms. Throws a typed error the caller maps.
 */
async function prepareOfferSigning(workspaceId: string, offer: Offer) {
  const channel = (await getWorkspaceEsignStatus(workspaceId)).offerSignatureChannel;
  if (channel === "esign") {
    try {
      await createOfferEnvelope({ workspaceId, offer });
    } catch (error) {
      log.error({ error, offerId: offer.id }, "send: DocuSeal submission creation failed");
      throw new OfferLifecycleError(signingFailureCode(error));
    }
    return;
  }
  if (channel !== "native") return;

  let prepared;
  try {
    prepared = await getOrCreateNativeOfferDocument({ workspaceId, offer });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "send: native offer letter creation failed");
    throw new OfferLifecycleError("letterFailed");
  }
  if (!prepared) throw new OfferLifecycleError("letterFailed");
  if (!isSignableNativeFieldsSnapshot(prepared.fieldsSnapshot)) {
    throw new OfferLifecycleError("signatureFieldRequired");
  }
  try {
    // Re-read the row: the letter step may have replaced the signing pointers.
    const current = (await getOfferRecord(workspaceId, offer.id)) ?? offer;
    await ensureNativeOfferEnvelope({
      workspaceId,
      offer: current,
      documentId: prepared.documentId,
      fieldsSnapshot: prepared.fieldsSnapshot,
    });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "send: native signature request failed");
    throw new OfferLifecycleError("letterFailed");
  }
}

/**
 * In-app copy of "you have an offer", so the candidate sees it in the portal
 * even when email is off or fails. Never lets a notification error fail the
 * send: the offer is already sent at this point.
 */
export async function notifyCandidateOfferSent(
  workspaceId: string,
  offer: Pick<Offer, "candidateId" | "applicationId" | "title">,
): Promise<void> {
  try {
    await createLocalizedPortalNotification({
      workspaceId,
      candidateId: offer.candidateId,
      type: "offer.sent",
      params: { offerTitle: offer.title },
      href: `/portal/applications/${offer.applicationId}`,
      metadata: { applicationId: offer.applicationId },
    });
  } catch (error) {
    log.error(error, "send: portal notification failed");
  }
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

/**
 * sent -> accepted | declined, with all post-commit work. Used by the
 * dashboard, REST/MCP, the candidate's own decline in the portal, and the
 * signature paths (DocuSeal webhook, reconciliation).
 */
export async function decideOfferNow(input: {
  workspaceId: string;
  /** null when the candidate's own action or signature decided. */
  actorUserId: string | null;
  offerId: string;
  decision: OfferDecision;
  source: OfferDecisionSource;
  decidedAt?: Date;
  declineReasonCode?: OfferDeclineReasonCode | null;
  declineReason?: string | null;
}): Promise<OfferDecisionResult> {
  const offer = await getOfferRecord(input.workspaceId, input.offerId);
  if (!offer) throw new OfferLifecycleError("offerNotFound");
  if (offer.status !== "sent") throw new OfferLifecycleError("notSent");

  const decided = await db.transaction((tx) =>
    applyOfferDecision(tx, {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      offer,
      decision: input.decision,
      source: input.source,
      decidedAt: input.decidedAt,
      declineReasonCode: input.declineReasonCode,
      declineReason: input.declineReason,
    }),
  );

  try {
    await completeOfferDecision({ workspaceId: input.workspaceId, decided });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "decision follow-up failed after commit");
  }
  if (decided.signingCycle) {
    await revokeProviderSubmission({
      workspaceId: input.workspaceId,
      submissionId: decided.signingCycle.providerSubmissionId,
      envelopeId: decided.signingCycle.envelopeId,
    });
  }
  return decided;
}

// ---------------------------------------------------------------------------
// Withdraw
// ---------------------------------------------------------------------------

export type WithdrawOfferResult = {
  offer: Offer;
  /** False when the DocuSeal request could not be archived (it is retried). */
  providerRevoked: boolean;
};

/**
 * draft | sent -> withdrawn, in two phases: the database
 * change (offer, approval, envelope, activity) commits first, then the
 * provider is told, outside any transaction. A provider outage therefore
 * cannot fail or roll back the withdrawal; the cron retries the archive and a
 * late signature on a withdrawn offer is ignored.
 */
export async function withdrawOfferNow(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
}): Promise<WithdrawOfferResult> {
  const { workspaceId, actorUserId } = input;
  const offer = await getOfferRecord(workspaceId, input.offerId);
  if (!offer) throw new OfferLifecycleError("offerNotFound");

  const closed = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: offers.status })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
      .for("update")
      .limit(1);
    if (
      !locked ||
      !["draft", "sent"].includes(locked.status)
    ) {
      throw new OfferLifecycleError("cannotWithdraw");
    }

    const [withdrawn] = await tx
      .update(offers)
      .set({ status: "withdrawn", decidedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.id, offer.id),
          inArray(offers.status, [...OPEN_OFFER_STATUSES]),
        ),
      )
      .returning();
    if (!withdrawn) throw new OfferLifecycleError("offerChanged");
    await settleOfferRequests(tx, { workspaceId, offerIds: [offer.id], change: "withdrawn", actorUserId });

    await tx
      .update(offerApprovals)
      .set({ status: "cancelled", decidedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(offerApprovals.workspaceId, workspaceId),
          eq(offerApprovals.offerId, offer.id),
          eq(offerApprovals.status, "pending"),
        ),
      );

    const cycle = await voidOfferSigningCycle(tx, {
      workspaceId,
      offerId: offer.id,
      reason: "offer_withdrawn",
    });
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: actorUserId,
      entityType: "application",
      entityId: offer.applicationId,
      type: "offer.withdrawn",
      metadata: { title: offer.title },
    });
    const withdrawnEvent = await persistOfferEvent(tx, "offer.withdrawn", withdrawn, {
      actorUserId,
      extra: { reason: "manual" },
    });
    return { withdrawn, cycle, previousStatus: locked.status, withdrawnEvent };
  });
  await publishOfferEvents([closed.withdrawnEvent]).catch((error) =>
    log.error({ error, offerId: offer.id }, "offer.withdrawn follow-up failed after commit"),
  );

  const providerRevoked = await revokeProviderSubmission({
    workspaceId,
    submissionId: closed.cycle.providerSubmissionId,
    envelopeId: closed.cycle.envelopeId,
  });

  // Only tell the candidate if they had actually received the offer.
  if (closed.previousStatus === "sent") {
    const recipient = await getOfferRecipient(workspaceId, offer.candidateId);
    if (recipient?.email) {
      try {
        const outboxId = await enqueueEmailOutbox(
          workspaceId,
          "offer.withdrawn",
          {
            candidateEmail: recipient.email,
            candidateName: recipient.firstName,
            companyName: recipient.companyName,
            jobTitle: offer.title,
          },
          offerEmailDedupeKey({ offerId: offer.id, kind: "withdrawn" }),
          actorUserId,
        );
        await processEmailOutbox({ ids: [outboxId], workspaceId });
      } catch (error) {
        log.error({ error, offerId: offer.id }, "withdraw: candidate email failed");
      }
    }
  }

  return { offer: closed.withdrawn, providerRevoked };
}
