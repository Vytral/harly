import "server-only";

import { and, count, desc, eq, gte, isNull, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  db,
  emailOutbox,
  interviews,
  offers,
  workspaceSettings,
} from "@harly/db";

import {
  ExpectedStateConflictError,
  TransitionError,
  transitionApplications,
  type TransitionActor,
} from "@/features/applications/transitions";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { UNKNOWN_OUTCOME_PREFIX } from "@/lib/email/outbox-processor";

import { findReviewApplication } from "./card";
import { getReviewHoldMinutes } from "./hold";
import type {
  DecisionResult,
  ReviewDecision,
  ReviewState,
  UndoResult,
  UndoToken,
} from "./shared";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Caller = {
  actor: WorkspaceSearchActor;
  transitionActor: TransitionActor;
  applicationId: string;
};

const SOURCE = { surface: "dashboard" } as const;

async function scheduledInterviews(workspaceId: string, applicationId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, workspaceId),
        eq(interviews.applicationId, applicationId),
        eq(interviews.status, "scheduled"),
      ),
    );
  return row?.value ?? 0;
}

async function latestRejection(tx: Tx, workspaceId: string, applicationId: string) {
  const [event] = await tx
    .select()
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, workspaceId),
        eq(activityEvents.entityType, "application"),
        eq(activityEvents.entityId, applicationId),
        eq(activityEvents.type, "application.rejected"),
      ),
    )
    .orderBy(desc(activityEvents.createdAt))
    .limit(1);
  return event;
}

function refusal(error: unknown): DecisionResult & { ok: false } {
  if (error instanceof ExpectedStateConflictError) return { ok: false, reason: "conflict" };
  if (error instanceof TransitionError) {
    if (error.code === "delayWithSentOffer") return { ok: false, reason: "offerNeedsConfirmation" };
    if (error.code === "permissionDenied" || error.code === "notFound") {
      return { ok: false, reason: "notAllowed" };
    }
    return { ok: false, reason: "refused", message: error.code };
  }
  throw error;
}

/** One decision on the person shown, only if they are still where the screen showed them. */
export async function decideReview({
  actor,
  transitionActor,
  applicationId,
  expected,
  decision,
}: Caller & { expected: ReviewState; decision: ReviewDecision }): Promise<DecisionResult> {
  const row = await findReviewApplication(actor, applicationId);
  if (!row) return { ok: false, reason: "notAllowed" };
  const workspaceId = actor.workspaceId;

  let sendEmail = false;
  let holdSeconds = 0;
  if (decision.kind === "reject") {
    const [sentOffer] = await db
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.applicationId, applicationId),
          eq(offers.status, "sent"),
        ),
      )
      .limit(1);
    if (sentOffer && !decision.acknowledgeOfferWithdrawal) {
      return { ok: false, reason: "offerNeedsConfirmation" };
    }
    sendEmail = decision.sendEmail && Boolean(row.candidate.email);
    // A withdrawn offer is visible at once, so there is nothing to hold back.
    if (sendEmail && !sentOffer) holdSeconds = (await getReviewHoldMinutes(workspaceId)) * 60;
  }

  const interviewsBefore = await scheduledInterviews(workspaceId, applicationId);
  let decisionId: string | undefined;
  let result;
  try {
    result = await transitionApplications({
      workspaceId,
      actor: transitionActor,
      applicationIds: [applicationId],
      transition:
        decision.kind === "reject"
          ? {
              kind: "reject",
              rejection: {
                reasonCode: decision.reasonCode,
                sendEmail,
                templateId: decision.templateId,
              },
            }
          : {
              kind: "move",
              toStageId: decision.toStageId,
              fromStageId: expected.stageId,
              notifyCandidate: decision.notifyCandidate,
            },
      expected,
      holdSeconds,
      source: SOURCE,
      inTransaction: async (tx) => {
        if (decision.kind === "reject") {
          decisionId = (await latestRejection(tx, workspaceId, applicationId))?.id;
          return;
        }
        const [history] = await tx
          .select({ id: applicationStageHistory.id })
          .from(applicationStageHistory)
          .where(
            and(
              eq(applicationStageHistory.workspaceId, workspaceId),
              eq(applicationStageHistory.applicationId, applicationId),
            ),
          )
          .orderBy(desc(applicationStageHistory.createdAt))
          .limit(1);
        decisionId = history?.id;
      },
    });
  } catch (error) {
    return refusal(error);
  }

  const applied = result.applications[0]!;
  if (!applied.changed || !decisionId) return { ok: false, reason: "conflict" };
  const current: ReviewState = {
    stageId: applied.application.currentStageId,
    status: applied.application.status,
  };
  const [email] = applied.effects.emails;
  return {
    ok: true,
    state: current,
    stageName: applied.toStageName,
    undo:
      decision.kind === "reject"
        ? { kind: "reject", rejectionId: decisionId, previous: expected, current }
        : { kind: "move", historyId: decisionId, previous: expected, current },
    emailed: Boolean(email),
    sendAt: email?.type === "rejected" && email.sendAt ? email.sendAt.toISOString() : null,
    withdrawnOffers: applied.effects.closedOffers.length,
    cancelledInterviews: Math.max(
      0,
      interviewsBefore - (await scheduledInterviews(workspaceId, applicationId)),
    ),
    emailWarning: result.emailWarning ?? null,
  };
}

/** The decision was changed by someone else since it was made. */
class StaleDecisionError extends Error {}

class EmailGoneError extends Error {
  constructor(readonly state: "emailSent" | "emailSending") {
    super(state);
  }
}

/**
 * Cancel the queued email of a decision, or fail because it is leaving or left.
 * The outbox claims rows with `skip locked` and this update waits for a claim in
 * progress, so exactly one of the two gets the row.
 */
async function recallEmail(tx: Tx, workspaceId: string, dedupeKey: string): Promise<void> {
  const key = and(eq(emailOutbox.workspaceId, workspaceId), eq(emailOutbox.dedupeKey, dedupeKey));
  await tx
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: "Cancelled: the decision was undone before this email was sent.",
      nextRetryAt: null,
    })
    .where(
      and(
        key,
        eq(emailOutbox.status, "pending"),
        isNull(emailOutbox.providerMessageId),
        isNull(emailOutbox.sentAt),
      ),
    );
  const [row] = await tx.select().from(emailOutbox).where(key).limit(1);
  if (!row) return;
  if (row.status === "processing") throw new EmailGoneError("emailSending");
  if (
    row.status === "sent" ||
    row.providerMessageId ||
    row.sentAt ||
    row.lastError?.startsWith(UNKNOWN_OUTCOME_PREFIX)
  ) {
    throw new EmailGoneError("emailSent");
  }
}

/**
 * Take back the caller's own last decision: through the core, to the stage the
 * person was in, and only while nobody else touched it and no email has left.
 */
export async function undoReview({
  actor,
  transitionActor,
  applicationId,
  token,
}: Caller & { token: UndoToken }): Promise<UndoResult> {
  if (!(await findReviewApplication(actor, applicationId))) {
    return { ok: false, reason: "notAllowed" };
  }
  const workspaceId = actor.workspaceId;
  let rejectedAt: Date | null = null;
  let toldByNow = false;

  const verify = async (tx: Tx) => {
    if (token.kind === "move") {
      const [decided] = await tx
        .select()
        .from(applicationStageHistory)
        .where(
          and(
            eq(applicationStageHistory.workspaceId, workspaceId),
            eq(applicationStageHistory.applicationId, applicationId),
            eq(applicationStageHistory.id, token.historyId),
            eq(applicationStageHistory.movedById, actor.userId),
          ),
        )
        .limit(1);
      if (!decided) throw new StaleDecisionError();
      // Only the move this undo just wrote may follow it.
      const [later] = await tx
        .select({ value: count() })
        .from(applicationStageHistory)
        .where(
          and(
            eq(applicationStageHistory.applicationId, applicationId),
            // Compared in the database: a JavaScript date drops the microseconds.
            sql`${applicationStageHistory.createdAt} > (select h."created_at" from "application_stage_history" h where h."id" = ${token.historyId})`,
          ),
        );
      if ((later?.value ?? 0) > 1) throw new StaleDecisionError();
      await recallEmail(tx, workspaceId, `pipeline:${token.historyId}`);
      return;
    }
    const event = await latestRejection(tx, workspaceId, applicationId);
    if (!event || event.id !== token.rejectionId || event.actorId !== actor.userId) {
      throw new StaleDecisionError();
    }
    const metadata = event.metadata as {
      emailSent?: boolean;
      emailEventId?: string;
      candidateNoticeAt?: string;
    };
    rejectedAt = event.createdAt;
    // Without a notice time the email was never held: it left with the decision.
    if (metadata.emailSent && !metadata.candidateNoticeAt) throw new EmailGoneError("emailSent");
    if (metadata.candidateNoticeAt) {
      await recallEmail(tx, workspaceId, `pipeline:${metadata.emailEventId}`);
    }
    toldByNow = !metadata.candidateNoticeAt || new Date(metadata.candidateNoticeAt) <= new Date();
  };

  let result;
  try {
    result = await transitionApplications({
      workspaceId,
      actor: transitionActor,
      applicationIds: [applicationId],
      // Reactivating returns to the open stage they were rejected from.
      transition:
        token.kind === "reject"
          ? { kind: "reactivate", sendEmail: false }
          : { kind: "move", toStageId: token.previous.stageId, notifyCandidate: false },
      expected: token.current,
      source: SOURCE,
      inTransaction: verify,
    });
  } catch (error) {
    if (error instanceof StaleDecisionError) return { ok: false, reason: "conflict" };
    if (error instanceof EmailGoneError) return { ok: false, reason: error.state };
    const failed = refusal(error).reason;
    return { ok: false, reason: failed === "offerNeedsConfirmation" ? "refused" : failed };
  }

  const applied = result.applications[0]!;
  let withdrawnOffers = 0;
  let cancelledInterviews = 0;
  let portalMayHaveShown = false;
  if (token.kind === "reject" && rejectedAt) {
    // Interview rows are stamped by the application clock, activity by the database.
    const since = new Date((rejectedAt as Date).getTime() - 5_000);
    const [[withdrawn], [cancelled], [settings]] = await Promise.all([
      db
        .select({ value: count() })
        .from(offers)
        .where(
          and(
            eq(offers.workspaceId, workspaceId),
            eq(offers.applicationId, applicationId),
            eq(offers.status, "withdrawn"),
            gte(offers.decidedAt, since),
          ),
        ),
      db
        .select({ value: count() })
        .from(interviews)
        .where(
          and(
            eq(interviews.workspaceId, workspaceId),
            eq(interviews.applicationId, applicationId),
            eq(interviews.status, "canceled"),
            gte(interviews.updatedAt, since),
          ),
        ),
      db
        .select({
          portal: workspaceSettings.candidatePortalEnabled,
          status: workspaceSettings.portalShowApplicationStatus,
        })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .limit(1),
    ]);
    withdrawnOffers = withdrawn?.value ?? 0;
    cancelledInterviews = cancelled?.value ?? 0;
    portalMayHaveShown = toldByNow && Boolean(settings?.portal) && settings?.status !== false;
  }
  return {
    ok: true,
    state: {
      stageId: applied.application.currentStageId,
      status: applied.application.status,
    },
    stageChanged: applied.application.currentStageId !== token.previous.stageId,
    portalMayHaveShown,
    withdrawnOffers,
    cancelledInterviews,
  };
}
