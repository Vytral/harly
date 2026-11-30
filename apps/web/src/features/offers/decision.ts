import "server-only";

import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  applicationStageHistory,
  offers,
  type Offer,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import {
  publishPersistedDomainEvents,
} from "@/server/events/emit";

import { ensureStageOfKind } from "@/features/pipeline/stage-resolver";
import {
  persistDomainEvent,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import {
  publishSiblingWithdrawals,
  withdrawSiblingApplicationsForHire,
  type SiblingWithdrawal,
} from "./withdraw-siblings";
import { getOfferRecipient, offerHasExpired } from "./core";
import {
  persistOfferEvent,
  publishOfferEvents,
  type PersistedOfferEvent,
} from "./events";
import { notifyOfferFollowers } from "./notify";
import type {
  OfferDecisionSource,
  OfferDeclineReasonCode,
} from "./shared";
import {
  voidOfferSigningCycle,
  type VoidedSigningCycle,
} from "./signing-cycle";

/**
 * The single offer-decision transition (sent -> accepted | declined), shared
 * by the dashboard action (`decideOffer`) and the REST API
 * (`decideOfferForApi`). Both callers used to carry their own copy and the
 * copies drifted; keep every rule below in this one place.
 *
 * Rules:
 *  - The application row is locked FOR UPDATE before anything is written, so
 *    two concurrent decisions (or a decision racing a reject/withdraw) are
 *    serialized instead of interleaving.
 *  - The hire guard always applies when accepting: the application must still
 *    be `active`. Otherwise accepting would silently revive a rejected or
 *    withdrawn candidacy or overwrite a competing decision. The whole
 *    transaction is rolled back (the offer is not marked accepted).
 *  - Accepting is always recorded as a stage move into the job's `hired`
 *    stage (found by kind, created when missing), withdraws the candidate's
 *    sibling applications and writes the `application.hired` activity.
 *  - The offer.accepted / offer.declined activity row, the domain event and the
 *    hiring-team notification are written inside the same transaction as the
 *    offer mutation, so every path (dashboard, REST, MCP, portal, DocuSeal,
 *    native signing, reconciliation) behaves the same.
 *  - A manual decision closes the signing cycle (envelope voided, letter no
 *    longer "pending signature"); a decision that comes FROM the signature does
 *    not.
 *  - Expiry is evaluated at `decidedAt` (the moment the candidate signed), not
 *    when a webhook or cron happens to run.
 *
 * Callers run `completeOfferDecision` after the transaction commits.
 */

export type OfferDecision = "accepted" | "declined";

export type OfferDecisionErrorCode =
  | "offerChanged"
  | "offerExpired"
  | "applicationNotFound"
  | "applicationNotActive"
  | "applicationChanged";

/** A rule that refuses the decision; callers map `code` to their own error type. */
export class OfferDecisionError extends Error {
  constructor(readonly code: OfferDecisionErrorCode) {
    super(code);
  }
}

type Tx = Parameters<Parameters<typeof import("@harly/db").db.transaction>[0]>[0];

/** Decisions that come from the candidate's own signature keep the envelope. */
const SIGNATURE_SOURCES: readonly OfferDecisionSource[] = [
  "docuseal",
  "native_signature",
  "reconciliation",
];

export type OfferDecisionResult = {
  offer: Offer;
  /** The `offer.accepted` / `offer.declined` event, published after commit. */
  offerEvent: PersistedOfferEvent;
  hiredEvent: PersistedDomainEvent | null;
  siblingWithdrawals: SiblingWithdrawal[];
  /** Provider submission to archive after commit (manual decisions only). */
  signingCycle: VoidedSigningCycle | null;
  /** Who is recorded as the actor on the post-commit events. */
  actorUserId: string | null;
  /** The user recorded on sibling withdrawals (the author when the actor is null). */
  siblingActorUserId: string;
};

export async function applyOfferDecision(
  tx: Tx,
  input: {
    workspaceId: string;
    /** The user who decided; null when the candidate's signature did. */
    actorUserId: string | null;
    offer: Pick<
      Offer,
      "id" | "applicationId" | "candidateId" | "jobId" | "title" | "createdById"
    >;
    decision: OfferDecision;
    source: OfferDecisionSource;
    /** When the decision happened (signature time). Defaults to now. */
    decidedAt?: Date;
    declineReasonCode?: OfferDeclineReasonCode | null;
    declineReason?: string | null;
    /** The automation run that caused this decision, so its events chain. */
    automationParentRunId?: string;
  },
): Promise<OfferDecisionResult> {
  const { workspaceId, actorUserId, offer, decision, source } = input;
  const decidedAt = input.decidedAt ?? new Date();
  // Sibling withdrawal still records a user; fall back to the offer's author
  // when the candidate's signature is the actor.
  const siblingActor = actorUserId ?? offer.createdById;

  // Lock the application first (accept only: a decline never touches it) so
  // every writer takes the locks in the same order.
  let application:
    | { id: string; status: string; currentStageId: string | null }
    | undefined;
  if (decision === "accepted") {
    [application] = await tx
      .select({
        id: applications.id,
        status: applications.status,
        currentStageId: applications.currentStageId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, offer.applicationId),
        ),
      )
      .for("update")
      .limit(1);
    if (!application) throw new OfferDecisionError("applicationNotFound");
    if (application.status !== "active") {
      throw new OfferDecisionError("applicationNotActive");
    }
  }

  const [current] = await tx
    .select({ status: offers.status, expiresAt: offers.expiresAt })
    .from(offers)
    .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
    .for("update")
    .limit(1);
  if (!current || current.status !== "sent") {
    throw new OfferDecisionError("offerChanged");
  }
  if (decision === "accepted" && offerHasExpired(current.expiresAt, decidedAt)) {
    throw new OfferDecisionError("offerExpired");
  }

  const [updated] = await tx
    .update(offers)
    .set({
      status: decision,
      decidedAt,
      decisionSource: source,
      declineReasonCode:
        decision === "declined" ? (input.declineReasonCode ?? null) : null,
      declineReason:
        decision === "declined" ? (input.declineReason?.trim() || null) : null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.id, offer.id),
        eq(offers.status, "sent"),
      ),
    )
    .returning();
  if (!updated) throw new OfferDecisionError("offerChanged");

  const offerEvent = await persistOfferEvent(
    tx,
    decision === "accepted" ? "offer.accepted" : "offer.declined",
    updated,
    {
      actorUserId,
      automationParentRunId: input.automationParentRunId,
      extra: { source },
    },
  );

  const signingCycle = SIGNATURE_SOURCES.includes(source)
    ? null
    : await voidOfferSigningCycle(tx, {
        workspaceId,
        offerId: offer.id,
        reason: `offer_${decision}`,
      });

  let siblingWithdrawals: SiblingWithdrawal[] = [];
  if (decision === "accepted" && application) {
    // A hire is always recorded as a stage move. The hired stage is found by
    // kind (not by name) and created when the job has none, so the
    // application never ends up `hired` without a history row.
    const hiredStage = await ensureStageOfKind(tx, {
      workspaceId,
      jobId: offer.jobId,
      kind: "hired",
    });

    const [hired] = await tx
      .update(applications)
      .set({
        status: "hired",
        currentStageId: hiredStage.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, application.id),
          eq(applications.status, "active"),
        ),
      )
      .returning({ id: applications.id });
    if (!hired) throw new OfferDecisionError("applicationChanged");

    if (hiredStage.id !== application.currentStageId) {
      await tx.insert(applicationStageHistory).values({
        workspaceId,
        applicationId: application.id,
        fromStageId: application.currentStageId,
        toStageId: hiredStage.id,
        movedById: actorUserId,
      });
    }

    siblingWithdrawals = await withdrawSiblingApplicationsForHire(tx, {
      workspaceId,
      candidateId: offer.candidateId,
      hiredApplicationId: application.id,
      actorUserId: siblingActor,
    });

    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "application.hired",
      metadata: { via: "offer", offerId: offer.id, source },
    });
  }

  // Audit log inside the tx so it is atomic with the decision mutation.
  await tx.insert(activityEvents).values({
    workspaceId,
    actorId: actorUserId,
    entityType: "application",
    entityId: offer.applicationId,
    type: decision === "accepted" ? "offer.accepted" : "offer.declined",
    metadata: {
      title: offer.title,
      source,
      ...(decision === "declined" && input.declineReasonCode
        ? { reasonCode: input.declineReasonCode }
        : {}),
    },
  });

  const hiredEvent =
    decision === "accepted"
      ? await persistDomainEvent(tx, {
          name: "application.hired",
          workspaceId,
          actorId: actorUserId ?? undefined,
          aggregateType: "application",
          aggregateId: offer.applicationId,
          automationParentRunId: input.automationParentRunId,
          payload: {
            application: { id: offer.applicationId, jobId: offer.jobId },
            candidate: { id: offer.candidateId },
            offer: { id: offer.id, title: offer.title },
          },
        })
      : null;

  await notifyDecision(tx, {
    workspaceId,
    actorUserId,
    offer,
    decision,
    reason: input.declineReason ?? null,
  });

  return {
    offer: updated,
    offerEvent,
    hiredEvent,
    siblingWithdrawals,
    signingCycle,
    actorUserId,
    siblingActorUserId: siblingActor,
  };
}

async function notifyDecision(
  tx: Tx,
  input: {
    workspaceId: string;
    actorUserId: string | null;
    offer: Pick<Offer, "id" | "candidateId" | "jobId" | "title" | "createdById">;
    decision: OfferDecision;
    reason: string | null;
  },
) {
  const t = await getTranslations("server.offers.actions");
  const recipient = await getOfferRecipient(
    input.workspaceId,
    input.offer.candidateId,
  );
  await notifyOfferFollowers({
    database: tx,
    workspaceId: input.workspaceId,
    offer: input.offer,
    actorId: input.actorUserId,
    type: input.decision === "accepted" ? "offer.accepted" : "offer.declined",
    title: t("hiringTeamTitle", {
      decision: t(`decisions.${input.decision}`),
      title: input.offer.title,
    }),
    body: recipient?.firstName ?? t("candidateFallback"),
    copy: {
      key: input.decision === "accepted" ? "offerAccepted" : "offerDeclined",
      values: { offerTitle: input.offer.title },
    },
    dedupeKey: `offer:${input.offer.id}:${input.decision}`,
  });
}

/**
 * Post-commit work shared by every decision path: publish the sibling
 * withdrawals and the hire event/webhook. Failures are the caller's to log; the
 * decision itself is already durable.
 */
export async function completeOfferDecision(input: {
  workspaceId: string;
  offer: Pick<Offer, "id" | "applicationId" | "candidateId" | "jobId" | "title">;
  decided: OfferDecisionResult;
}): Promise<void> {
  const { workspaceId, offer, decided } = input;
  await publishOfferEvents([decided.offerEvent]);
  await publishSiblingWithdrawals({
    workspaceId,
    actorUserId: decided.siblingActorUserId,
    withdrawals: decided.siblingWithdrawals,
  });
  if (decided.hiredEvent) {
    await publishPersistedDomainEvents([decided.hiredEvent]);
    await emitWebhookEvent(
      workspaceId,
      "application.hired",
      {
        application: { id: offer.applicationId, jobId: offer.jobId },
        candidate: { id: offer.candidateId },
        offer: { id: offer.id, title: offer.title },
        eventId: decided.hiredEvent.eventId,
      },
      {
        actorId: decided.actorUserId ?? undefined,
        skipDomainEvent: true,
        eventId: decided.hiredEvent.eventId,
      },
    );
  }
}
