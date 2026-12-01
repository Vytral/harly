import "server-only";

import { cache } from "react";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidates,
  db,
  effectiveStageKindSql,
  interviewFeedbackRequests,
  interviews,
  jobs,
  jobStages,
  scorecards,
  stageIsAnyKindSql,
} from "@harly/db";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { daysSince } from "@/lib/date";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import {
  indexMyScorecards,
  isPendingMyReview,
  needsScheduling,
  REVIEW_STAGE_KINDS,
  reviewQueueSection,
  type ReviewQueueAction,
  type ReviewQueueSection,
  type ReviewStageKind,
} from "./rules";

/**
 * Review queue: the single source of truth for "what do I owe a review on".
 * Home counts, the greeting and the queue page must all read from here.
 *
 *   getReviewQueue(actor, { limit? }) -> { total, waitingOverWeek, items }
 *   getNeedsScheduling(actor, { limit? }) -> { total, items }
 *
 * `total` (and `waitingOverWeek`) always cover the whole result set; `limit`
 * only trims `items`. Items are ordered longest-waiting first, with the
 * application id as a stable tie-break, so a caller walking the queue
 * (previous / next) gets a deterministic order. The predicate lives in
 * `./rules` (documented there) and is scoped to the actor's job scope and
 * `candidates:view`; an actor without that permission gets an empty result.
 */

const WAITING_OVER_WEEK_DAYS = 7;

export type ReviewQueueItem = {
  /** Application id: the unit the queue walks, one entry per application. */
  applicationId: string;
  candidateId: string;
  name: string;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  job: string;
  stage: string;
  /** `other` for feedback a teammate requested on an application outside review stages. */
  stageKind: ReviewStageKind | "other";
  /** Stable code for the work owed; the UI resolves its label. */
  action: ReviewQueueAction;
  /** Days since the application entered its current stage. */
  ageDays: number;
};

export type SchedulingItem = {
  applicationId: string;
  candidateId: string;
  name: string;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  job: string;
  stage: string;
  ageDays: number;
};

type Options = { limit?: number };
type QueueOptions = Options & {
  /** Only one Home section of the queue (`./rules`, `reviewQueueSection`). Totals follow it. */
  section?: ReviewQueueSection;
};

/** Active applications in review-type stages within the actor's scope. */
const loadReviewStageRows = cache(async (actor: WorkspaceSearchActor) => {
  const [rows, mine, owed, gravatarEnabled] = await Promise.all([
    db
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        first: candidates.firstName,
        last: candidates.lastName,
        email: candidates.email,
        avatarUrl: candidates.avatarUrl,
        githubUrl: candidates.githubUrl,
        jobTitle: jobs.title,
        stageId: jobStages.id,
        stageName: jobStages.name,
        stageKind: effectiveStageKindSql(jobStages),
        appliedAt: applications.appliedAt,
        enteredAt: sql<string | null>`(select max(${applicationStageHistory.createdAt}) from ${applicationStageHistory} where ${applicationStageHistory.applicationId} = ${applications.id} and ${applicationStageHistory.workspaceId} = ${actor.workspaceId})`,
        hasInterview: sql<boolean>`exists (select 1 from ${interviews} where ${interviews.applicationId} = ${applications.id} and ${interviews.workspaceId} = ${actor.workspaceId} and ${interviews.status} <> 'canceled')`,
      })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          eq(candidates.id, applications.candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.workspaceId, actor.workspaceId),
          eq(jobs.id, applications.jobId),
          isNull(jobs.deletedAt),
        ),
      )
      .innerJoin(
        jobStages,
        and(
          eq(jobStages.workspaceId, actor.workspaceId),
          eq(jobStages.id, applications.currentStageId),
          stageIsAnyKindSql(jobStages, REVIEW_STAGE_KINDS),
          isNull(jobStages.archivedAt),
        ),
      )
      .where(
        and(
          eq(applications.workspaceId, actor.workspaceId),
          eq(applications.status, "active"),
          jobScopeSql(actor),
        ),
      ),
    db
      .select({
        applicationId: scorecards.applicationId,
        stageId: scorecards.stageId,
        stageName: scorecards.stageName,
      })
      .from(scorecards)
      .where(
        and(
          eq(scorecards.workspaceId, actor.workspaceId),
          eq(scorecards.authorId, actor.userId),
        ),
      ),
    db
      .select({
        interviewId: interviewFeedbackRequests.interviewId,
        requestedApplicationId: interviewFeedbackRequests.applicationId,
        requestedAt: interviewFeedbackRequests.createdAt,
        applicationId: interviews.applicationId,
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
      })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
      .where(
        and(
          eq(interviewFeedbackRequests.workspaceId, actor.workspaceId),
          eq(interviewFeedbackRequests.userId, actor.userId),
          eq(interviewFeedbackRequests.status, "pending"),
        ),
      ),
    getWorkspaceGravatarEnabled(actor.workspaceId),
  ]);

  // Oldest ended interview per application: how long the feedback has waited.
  const owedSince = new Map<string, Date>();
  // Feedback a teammate asked for, waiting since the request.
  const requestedSince = new Map<string, Date>();
  for (const request of owed) {
    if (request.interviewId === null) {
      if (!request.requestedApplicationId) continue;
      const current = requestedSince.get(request.requestedApplicationId);
      if (!current || request.requestedAt < current) {
        requestedSince.set(request.requestedApplicationId, request.requestedAt);
      }
      continue;
    }
    if (!request.applicationId || !request.scheduledAt || request.durationMins === null) continue;
    const endedAt = new Date(request.scheduledAt.getTime() + request.durationMins * 60_000);
    const current = owedSince.get(request.applicationId);
    if (!current || endedAt < current) owedSince.set(request.applicationId, endedAt);
  }

  return {
    rows: rows.map((r) => ({
      ...r,
      // The where clause admits only these two kinds.
      kind: r.stageKind as ReviewStageKind,
      name: `${r.first} ${r.last}`,
      ageDays: daysSince(r.enteredAt ?? r.appliedAt),
      owesInterviewFeedback: owedSince.has(r.applicationId),
      owesRequestedFeedback: requestedSince.has(r.applicationId),
    })),
    owedSince,
    requestedSince,
    mine: indexMyScorecards(mine),
    gravatarEnabled,
  };
});

/**
 * Applications I owe interview feedback on that are no longer in a review
 * stage (the candidate moved on, or the interview stage was archived). They
 * stay in my queue until I give the feedback.
 */
async function loadFeedbackOnlyItems(
  actor: WorkspaceSearchActor,
  owedSince: ReadonlyMap<string, Date>,
  requestedSince: ReadonlyMap<string, Date>,
  alreadyListed: ReadonlySet<string>,
  gravatarEnabled: boolean,
): Promise<ReviewQueueItem[]> {
  const missing = [...new Set([...owedSince.keys(), ...requestedSince.keys()])].filter(
    (id) => !alreadyListed.has(id),
  );
  if (missing.length === 0) return [];
  const rows = await db
    .select({
      applicationId: applications.id,
      candidateId: candidates.id,
      first: candidates.firstName,
      last: candidates.lastName,
      email: candidates.email,
      avatarUrl: candidates.avatarUrl,
      githubUrl: candidates.githubUrl,
      jobTitle: jobs.title,
      stageName: jobStages.name,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.status, "active"),
        inArray(applications.id, missing),
        jobScopeSql(actor),
      ),
    );
  return rows.map((r) => ({
    applicationId: r.applicationId,
    candidateId: r.candidateId,
    name: `${r.first} ${r.last}`,
    avatarUrl: r.avatarUrl,
    avatarFallbackSrcs: candidateAvatarFallbackSrcs(r.email, r.githubUrl, { gravatarEnabled }),
    job: r.jobTitle,
    stage: r.stageName ?? "",
    ...(owedSince.has(r.applicationId)
      ? {
          stageKind: "interview" as const,
          action: "interviewFeedback" as const,
          ageDays: daysSince(owedSince.get(r.applicationId)!),
        }
      : {
          stageKind: "other" as const,
          action: "requestedFeedback" as const,
          ageDays: daysSince(requestedSince.get(r.applicationId)!),
        }),
  }));
}

const oldestFirst = (
  a: { ageDays: number; applicationId: string },
  b: { ageDays: number; applicationId: string },
) => b.ageDays - a.ageDays || a.applicationId.localeCompare(b.applicationId);

export async function getReviewQueue(
  actor: WorkspaceSearchActor,
  { limit, section }: QueueOptions = {},
): Promise<{ total: number; waitingOverWeek: number; items: ReviewQueueItem[] }> {
  if (!actorHasPermission(actor, "candidates:view")) {
    return { total: 0, waitingOverWeek: 0, items: [] };
  }
  const { rows, mine, owedSince, requestedSince, gravatarEnabled } = await loadReviewStageRows(actor);

  const pending = rows
    .filter((r) =>
      isPendingMyReview(
        {
          applicationId: r.applicationId,
          stageId: r.stageId,
          stageName: r.stageName,
          kind: r.kind,
          hasInterview: r.hasInterview,
          owesInterviewFeedback: r.owesInterviewFeedback,
          owesRequestedFeedback: r.owesRequestedFeedback,
        },
        mine,
      ),
    )
    .sort(oldestFirst);

  const stageItems: ReviewQueueItem[] = pending.map((r) => ({
    applicationId: r.applicationId,
    candidateId: r.candidateId,
    name: r.name,
    avatarUrl: r.avatarUrl,
    avatarFallbackSrcs: candidateAvatarFallbackSrcs(r.email, r.githubUrl, { gravatarEnabled }),
    job: r.jobTitle,
    stage: r.stageName,
    stageKind: r.kind,
    action:
      r.kind === "interview" && r.owesInterviewFeedback
        ? "interviewFeedback"
        : r.owesRequestedFeedback
          ? "requestedFeedback"
          : r.kind === "interview"
            ? "interviewFeedback"
            : "resumeReview",
    // Feedback waits from the end of the interview (or from the request), not
    // from the stage entry.
    ageDays:
      r.kind === "interview" && owedSince.has(r.applicationId)
        ? daysSince(owedSince.get(r.applicationId)!)
        : requestedSince.has(r.applicationId)
          ? daysSince(requestedSince.get(r.applicationId)!)
          : r.ageDays,
  }));
  const feedbackOnly = await loadFeedbackOnlyItems(
    actor,
    owedSince,
    requestedSince,
    new Set(rows.map((r) => r.applicationId)),
    gravatarEnabled,
  );
  const all = [...stageItems, ...feedbackOnly]
    .filter((item) => !section || reviewQueueSection(item.action) === section)
    .sort(oldestFirst);

  return {
    total: all.length,
    waitingOverWeek: all.filter((r) => r.ageDays > WAITING_OVER_WEEK_DAYS).length,
    items: all.slice(0, limit),
  };
}

/** Interview-stage applications that have no interview scheduled yet. */
export async function getNeedsScheduling(
  actor: WorkspaceSearchActor,
  { limit }: Options = {},
): Promise<{ total: number; items: SchedulingItem[] }> {
  if (!actorHasPermission(actor, "candidates:view")) return { total: 0, items: [] };
  const { rows, gravatarEnabled } = await loadReviewStageRows(actor);

  const waiting = rows
    .filter((r) =>
      needsScheduling({
        applicationId: r.applicationId,
        stageId: r.stageId,
        stageName: r.stageName,
        kind: r.kind,
        hasInterview: r.hasInterview,
      }),
    )
    .sort(oldestFirst);

  return {
    total: waiting.length,
    items: waiting.slice(0, limit).map((r) => ({
      applicationId: r.applicationId,
      candidateId: r.candidateId,
      name: r.name,
      avatarUrl: r.avatarUrl,
      avatarFallbackSrcs: candidateAvatarFallbackSrcs(r.email, r.githubUrl, { gravatarEnabled }),
      job: r.jobTitle,
      stage: r.stageName,
      ageDays: r.ageDays,
    })),
  };
}
