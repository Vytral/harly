import "server-only";

import { announceAllFeedback } from "@/features/comms/milestones";
import { and, desc, eq, exists, isNull, lt, or, sql } from "drizzle-orm";

import { getMemberPermissions } from "@/features/workspaces/member-permissions";

import { ApiError, type Cursor } from "@harly/api";
import {
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  jobHiringTeam,
  jobs,
  member,
  scorecards,
  type Scorecard,
} from "@harly/db";

import {
  fulfilApplicationFeedbackRequests,
  hasOpenFeedbackRequest,
} from "@/features/review/feedback-requests";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
} from "@/server/events/emit";
import { emitWebhookEvent, webhookOptionsAfterPersist } from "@/server/webhooks/emit";
import { findActiveJobStage } from "./stage";
import { SCORECARD_UPDATED_ACTION } from "./history";
import {
  resolveScorecardEntries,
  UnknownCriterionError,
} from "@/features/evaluations/scorecard-criteria";
import {
  visibleScorecardEntries,
  type ScorecardEntry,
} from "@/features/evaluations/scorecard-entries";
import { logAuditEvent } from "@/lib/audit-log";
import { stableJson } from "@/lib/evaluation/snapshot";
import { interviewFeedbackBlock } from "@/features/applications/next-steps";
import { scorecardScopeSql, type ActorAccess } from "@/features/workspaces/actor-access";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";

/** Workspace-scoped scorecard service for REST API. Never reads session state. */

export type ScorecardApiInput = {
  candidateId: string;
  applicationId?: string | null;
  stageId?: string | null;
  stageName?: string | null;
  /** The interview this feedback is about: one scorecard per author and interview. */
  interviewId?: string | null;
  rating: "strong" | "mixed" | "weak";
  comment?: string | null;
  criteria?: ScorecardEntry[];
  rubricId?: string | null;
};

export const INTERVIEW_NOT_ENDED_MESSAGE =
  "Feedback for this interview opens once the interview has ended.";
export const INTERVIEW_NOT_HELD_MESSAGE =
  "This interview was canceled or the candidate did not show up, so it takes no feedback.";

/** `seesPrivate`: whether the reader may see assessments of private criteria. */
export function serializeScorecard(scorecard: Scorecard, seesPrivate = false) {
  return {
    id: scorecard.id,
    candidateId: scorecard.candidateId,
    applicationId: scorecard.applicationId,
    stageId: scorecard.stageId,
    stageName: scorecard.stageName,
    interviewId: scorecard.interviewId,
    authorId: scorecard.authorId,
    rating: scorecard.rating,
    comment: scorecard.comment,
    criteria: visibleScorecardEntries(scorecard.criteria, seesPrivate),
    createdAt: scorecard.createdAt.toISOString(),
    updatedAt: scorecard.updatedAt.toISOString(),
  };
}

function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(scorecards.createdAt, createdAt),
    and(eq(scorecards.createdAt, createdAt), lt(scorecards.id, cursor.id)),
  );
}

export async function listScorecardsForApi(input: {
  workspaceId: string;
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  candidateId?: string;
  applicationId?: string;
  cursor: Cursor | null;
  limit: number;
}): Promise<Scorecard[]> {
  return db
    .select()
    .from(scorecards)
    .where(
      and(
        eq(scorecards.workspaceId, input.workspaceId),
        scorecardScopeSql(input.viewer, {
          interviewId: scorecards.interviewId,
          applicationId: scorecards.applicationId,
          candidateId: scorecards.candidateId,
        }),
        exists(
          db
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, scorecards.candidateId),
                eq(candidates.workspaceId, input.workspaceId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
        input.candidateId
          ? eq(scorecards.candidateId, input.candidateId)
          : undefined,
        input.applicationId
          ? eq(scorecards.applicationId, input.applicationId)
          : undefined,
        cursorWhere(input.cursor),
      ),
    )
    .orderBy(desc(scorecards.createdAt), desc(scorecards.id))
    .limit(input.limit + 1);
}

/**
 * The author's scorecard this submission would edit: one per interview, or one
 * per stage for feedback that is not about an interview.
 */
export async function findOwnScorecard(
  database: Pick<typeof db, "select">,
  input: {
    workspaceId: string;
    applicationId: string;
    userId: string;
    interviewId: string | null;
    stageId: string | null;
  },
): Promise<Scorecard | undefined> {
  const [row] = await database
    .select()
    .from(scorecards)
    .where(
      and(
        eq(scorecards.workspaceId, input.workspaceId),
        eq(scorecards.applicationId, input.applicationId),
        eq(scorecards.authorId, input.userId),
        input.interviewId
          ? eq(scorecards.interviewId, input.interviewId)
          : and(
              isNull(scorecards.interviewId),
              input.stageId ? eq(scorecards.stageId, input.stageId) : isNull(scorecards.stageId),
            ),
      ),
    )
    .limit(1);
  return row;
}

export async function createScorecardForApi(input: {
  workspaceId: string;
  actorUserId: string;
  values: ScorecardApiInput;
  /**
   * The `updatedAt` of the scorecard the author started from, or null for none.
   * A different stored one means another window saved in between.
   */
  expectedUpdatedAt?: string | null;
}): Promise<Scorecard> {
  const [actor] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, input.workspaceId),
        eq(member.userId, input.actorUserId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  if (!actor) throw ApiError.unprocessable("A workspace actor is required.");

  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        eq(candidates.id, input.values.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!candidate) throw ApiError.notFound("Candidate not found.");

  let application:
    | { id: string; candidateId: string; jobId: string; currentStageId: string | null }
    | undefined;

  // An interview pins the scorecard to its application; the caller may omit it.
  let interview: { id: string; applicationId: string } | undefined;
  if (input.values.interviewId) {
    const [row] = await db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        candidateId: interviews.candidateId,
        status: interviews.status,
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
      })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, input.workspaceId),
          eq(interviews.id, input.values.interviewId),
        ),
      )
      .limit(1);
    if (!row || row.candidateId !== candidate.id) {
      throw ApiError.notFound("Interview not found.");
    }
    if (input.values.applicationId && input.values.applicationId !== row.applicationId) {
      throw ApiError.unprocessable("Interview does not belong to this application.");
    }
    // Feedback is about an interview that took place: once it is completed or
    // its end time has passed, never for a canceled one or a no-show.
    const block = interviewFeedbackBlock(row, new Date());
    if (block === "afterInterviewEnds") {
      throw new ApiError("conflict", INTERVIEW_NOT_ENDED_MESSAGE, { code: "interview_not_ended" });
    }
    if (block === "interviewNotHeld") {
      throw new ApiError("conflict", INTERVIEW_NOT_HELD_MESSAGE, { code: "interview_not_held" });
    }
    interview = { id: row.id, applicationId: row.applicationId };
  }
  const applicationId = input.values.applicationId ?? interview?.applicationId;

  if (applicationId) {
    const [row] = await db
      .select({
        id: applications.id,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
        currentStageId: applications.currentStageId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.id, applicationId),
          exists(
            db
              .select({ id: candidates.id })
              .from(candidates)
              .where(
                and(
                  eq(candidates.id, applications.candidateId),
                  eq(candidates.workspaceId, input.workspaceId),
                  isNull(candidates.deletedAt),
                ),
              ),
          ),
          exists(
            db
              .select({ id: jobs.id })
              .from(jobs)
              .where(
                and(
                  eq(jobs.id, applications.jobId),
                  eq(jobs.workspaceId, input.workspaceId),
                  isNull(jobs.deletedAt),
                ),
              ),
          ),
        ),
      )
      .limit(1);
    if (!row) throw ApiError.notFound("Application not found.");
    if (row.candidateId !== candidate.id) {
      throw ApiError.unprocessable("Application does not belong to this candidate.");
    }
    application = row;
  }

  if ((input.values.stageId || input.values.stageName) && !application) {
    throw ApiError.unprocessable("A stage requires an application.");
  }
  if (interview && !application) {
    throw ApiError.unprocessable("An interview requires an application.");
  }

  let stage: { id: string; name: string } | undefined;
  if (input.values.stageId || input.values.stageName) {
    const resolved = await findActiveJobStage(db, {
      workspaceId: input.workspaceId,
      jobId: application!.jobId,
      stageId: input.values.stageId,
      stageName: input.values.stageName,
    });
    if (!resolved) {
      throw ApiError.unprocessable(
        "Stage is archived or does not belong to the application job.",
      );
    }
    stage = resolved;
  } else if (application?.currentStageId) {
    // No stage given: the feedback belongs to where the application is now.
    // The review queue keys on the stage, so leaving it empty would never
    // clear the item. An archived current stage stays unset.
    stage =
      (await findActiveJobStage(db, {
        workspaceId: input.workspaceId,
        jobId: application.jobId,
        stageId: application.currentStageId,
      })) ?? undefined;
  }

  if (
    stage &&
    input.values.stageName &&
    input.values.stageName !== stage.name
  ) {
    throw ApiError.unprocessable("Stage name does not match stage id.");
  }

  if (application) {
    await assertMayGiveFeedback({
      workspaceId: input.workspaceId,
      userId: actor.userId,
      applicationId: application.id,
      jobId: application.jobId,
    });
  }

  const values = {
    rating: input.values.rating,
    comment: input.values.comment?.trim() || null,
    stageId: stage?.id ?? null,
    stageName: stage?.name ?? null,
    interviewId: interview?.id ?? null,
  };
  const seesPrivate = application
    ? seesPrivateCriteria(await getMemberPermissions(input.workspaceId, actor.userId))
    : false;

  let resubmitted = false;
  let changed = false;
  const saved = await db.transaction(async (tx) => {
    let row: Scorecard | undefined;
    let existing: Scorecard | undefined;
    if (application) {
      // Two windows of one author save one after the other, never side by side.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`scorecard:${input.workspaceId}:${application.id}:${actor.userId}`}, 0))`,
      );
      existing = await findOwnScorecard(tx, {
        workspaceId: input.workspaceId,
        applicationId: application.id,
        userId: actor.userId,
        interviewId: interview?.id ?? null,
        stageId: stage?.id ?? null,
      });
      if (
        input.expectedUpdatedAt !== undefined &&
        (existing?.updatedAt.toISOString() ?? null) !== input.expectedUpdatedAt
      ) {
        throw new ApiError("conflict", "This scorecard was saved somewhere else in the meantime.", {
          code: "scorecard_changed",
        });
      }
    }
    // A caller that sends no criteria leaves the stored assessments as they are.
    let assessment: { criteria: ScorecardEntry[]; rubricId: string | null } | undefined;
    if (input.values.criteria) {
      assessment = application
        ? await resolveScorecardEntries(tx, {
            workspaceId: input.workspaceId,
            jobId: application.jobId,
            entries: input.values.criteria,
            rubricId: input.values.rubricId,
            previous: existing,
            seesPrivate,
          }).catch((error: unknown) => {
            if (error instanceof UnknownCriterionError) throw ApiError.unprocessable(error.message);
            throw error;
          })
        : { criteria: input.values.criteria.map(({ label, score }) => ({ label, score })), rubricId: null };
    }
    if (existing) {
      resubmitted = true;
      changed =
        existing.rating !== values.rating ||
        existing.comment !== values.comment ||
        (assessment !== undefined && stableJson(existing.criteria) !== stableJson(assessment.criteria));
      [row] = await tx
        .update(scorecards)
        .set({ ...values, ...assessment, updatedAt: new Date() })
        .where(eq(scorecards.id, existing.id))
        .returning();
    }
    if (!row) {
      [row] = await tx
        .insert(scorecards)
        .values({
          workspaceId: input.workspaceId,
          candidateId: candidate.id,
          applicationId: application?.id ?? null,
          authorId: actor.userId,
          ...values,
          ...assessment,
        })
        .returning();
    }
    if (!row) throw ApiError.internal("Unable to create scorecard.");

    if (application) {
      // Feedback a teammate asked for on this application is answered by any scorecard on it.
      await fulfilApplicationFeedbackRequests(tx, {
        workspaceId: input.workspaceId,
        applicationId: application.id,
        userId: actor.userId,
        scorecardId: row.id,
      });
    }
    if (interview) {
      await tx
        .update(interviewFeedbackRequests)
        .set({ status: "submitted", scorecardId: row.id, updatedAt: new Date() })
        .where(
          and(
            eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
            eq(interviewFeedbackRequests.interviewId, interview.id),
            eq(interviewFeedbackRequests.userId, actor.userId),
          ),
        );
    }
    const event = await persistDomainEvent(tx, {
      name: "scorecard.submitted",
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      aggregateType: "scorecard",
      aggregateId: row.id,
      payload: {
        scorecard: serializeScorecard(row),
        candidate: { id: row.candidateId },
        ...(application
          ? {
              application: { id: application.id },
              job: { id: application.jobId },
            }
          : {}),
        ...(interview ? { interview: { id: interview.id } } : {}),
        resubmitted,
      },
    });
    return { row, event };
  });
  // The trace of an edit after submitting. No ratings or text: the audit log
  // has its own readers, who may still owe feedback here.
  if (changed) {
    await logAuditEvent({
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: SCORECARD_UPDATED_ACTION,
      resourceType: "scorecard",
      resourceId: saved.row.id,
    });
  }
  if (application) {
    const about = { workspaceId: input.workspaceId, applicationId: application.id, actorUserId: actor.userId };
    if (interview) await announceAllFeedback({ ...about, interviewId: interview.id });
    // What a teammate asked for on the profile is answered by any scorecard.
    await announceAllFeedback(about);
  }
  await publishPersistedDomainEvents([saved.event]);
  await emitWebhookEvent(
    input.workspaceId,
    "scorecard.submitted",
    { ...saved.event.payload, eventId: saved.event.eventId },
    webhookOptionsAfterPersist(saved.event),
  );
  return saved.row;
}

/**
 * Feedback comes from the people who ran the interview or own the job: an
 * interviewer or panelist of one of the application's interviews, a member of
 * the job's hiring team, or someone who manages that team (the owner, admins
 * and recruiters who can add themselves to it anyway). Everyone also needs the
 * `interviews:feedback` permission.
 */
export async function assertMayGiveFeedback(input: {
  workspaceId: string;
  userId: string;
  applicationId: string;
  jobId: string;
}): Promise<void> {
  const permissions = await getMemberPermissions(input.workspaceId, input.userId);
  if (!permissions.includes("interviews:feedback")) {
    throw ApiError.forbidden("You do not have permission to submit interview feedback.");
  }
  const [onTeam] = await db
    .select({ id: jobHiringTeam.id })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, input.workspaceId),
        eq(jobHiringTeam.jobId, input.jobId),
        eq(jobHiringTeam.userId, input.userId),
      ),
    )
    .limit(1);
  if (onTeam) return;

  const [interviewer] = await db
    .select({ id: interviews.id })
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.applicationId, input.applicationId),
        or(
          eq(interviews.interviewerId, input.userId),
          exists(
            db
              .select({ id: interviewParticipants.id })
              .from(interviewParticipants)
              .where(
                and(
                  eq(interviewParticipants.interviewId, interviews.id),
                  eq(interviewParticipants.userId, input.userId),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  if (interviewer) return;

  if (permissions.includes("hiring_team:manage")) return;
  // Someone asked for feedback on this application may give it.
  if (await hasOpenFeedbackRequest(input)) return;
  throw ApiError.forbidden(
    "Only the interviewers and the hiring team of this job can submit feedback.",
  );
}
