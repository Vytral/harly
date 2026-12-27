import "server-only";

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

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
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { REVIEW_STAGE_KINDS, type ReviewStageKind } from "./rules";

/**
 * Review queue: the single source of truth for "what do I owe a review on".
 * Home counts, the greeting and the queue page must all read from here.
 *
 *   getReviewQueue(actor, { limit? }) -> { total, waitingOverWeek, items }
 *   countReviewQueue(actor) -> total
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
  action: "interviewFeedback" | "resumeReview" | "requestedFeedback";
  /** Days since the application entered its current stage. */
  ageDays: number;
};

export type SchedulingItem = {
  applicationId: string;
  candidateId: string;
  name: string;
  job: string;
  stage: string;
  ageDays: number;
};

type Options = { limit?: number };
type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** When an ended interview or a teammate's request started waiting on me, per application. */
function myRequestsSql(actor: WorkspaceSearchActor): SQL {
  return sql`(
    select case when ${interviewFeedbackRequests.interviewId} is null
        then ${interviewFeedbackRequests.applicationId} else ${interviews.applicationId} end as application_id,
      min(${interviews.scheduledAt} + ${interviews.durationMins} * interval '1 minute')
        filter (where ${interviewFeedbackRequests.interviewId} is not null) as owed_since,
      min(${interviewFeedbackRequests.createdAt})
        filter (where ${interviewFeedbackRequests.interviewId} is null) as requested_since
    from ${interviewFeedbackRequests}
    left join ${interviews} on ${interviews.id} = ${interviewFeedbackRequests.interviewId}
    where ${interviewFeedbackRequests.workspaceId} = ${actor.workspaceId}
      and ${interviewFeedbackRequests.userId} = ${actor.userId}
      and ${interviewFeedbackRequests.status} = 'pending'
    group by 1
  ) mine`;
}

/** Joins and filters shared by every queue query: a live person on a live job in scope. */
function visibleSql(actor: WorkspaceSearchActor): { joins: SQL; where: SQL } {
  return {
    joins: sql`inner join ${candidates} on ${candidates.workspaceId} = ${actor.workspaceId} and ${candidates.id} = ${applications.candidateId} and ${candidates.deletedAt} is null and ${candidates.anonymizedAt} is null
      inner join ${jobs} on ${jobs.workspaceId} = ${actor.workspaceId} and ${jobs.id} = ${applications.jobId} and ${jobs.deletedAt} is null`,
    where: and(
      eq(applications.workspaceId, actor.workspaceId),
      eq(applications.status, "active"),
      jobScopeSql(actor),
    )!,
  };
}

function reviewStageSql(actor: WorkspaceSearchActor): SQL {
  return and(
    eq(jobStages.workspaceId, actor.workspaceId),
    eq(jobStages.id, applications.currentStageId),
    stageIsAnyKindSql(jobStages, REVIEW_STAGE_KINDS),
    isNull(jobStages.archivedAt),
  )!;
}

/** When the application entered its current stage: the last move, else when they applied. */
const enteredSql = (actor: WorkspaceSearchActor) =>
  sql`coalesce((select max(${applicationStageHistory.createdAt}) from ${applicationStageHistory} where ${applicationStageHistory.applicationId} = ${applications.id} and ${applicationStageHistory.workspaceId} = ${actor.workspaceId}), ${applications.appliedAt})`;

/**
 * Every application I owe something on, one row each, as SQL. The predicate is
 * the one described in `./rules`; counting and paging both read this.
 */
function pendingSql(actor: WorkspaceSearchActor): SQL {
  const { joins, where } = visibleSql(actor);
  const kind = effectiveStageKindSql(jobStages);
  const reviewed = sql`exists (select 1 from ${scorecards} where ${scorecards.workspaceId} = ${actor.workspaceId} and ${scorecards.authorId} = ${actor.userId} and ${scorecards.applicationId} = ${applications.id} and (${scorecards.stageId} = ${jobStages.id} or (${scorecards.stageId} is null and ${scorecards.stageName} = ${jobStages.name})))`;
  // Applications in a review stage, then the feedback I owe on people who have left one.
  return sql`(
    select ${applications.id} as application_id, ${candidates.id} as candidate_id, ${jobs.title} as job_title,
      ${jobStages.name} as stage_name, ${kind} as stage_kind,
      case when ${kind} = 'interview' and mine.owed_since is not null then 'interviewFeedback'
        when mine.requested_since is not null then 'requestedFeedback'
        when ${kind} = 'interview' then 'interviewFeedback'
        else 'resumeReview' end as action,
      case when ${kind} = 'interview' and mine.owed_since is not null then mine.owed_since
        else coalesce(mine.requested_since, ${enteredSql(actor)}) end as since
    from ${applications}
    ${joins}
    inner join ${jobStages} on ${reviewStageSql(actor)}
    left join ${myRequestsSql(actor)} on mine.application_id = ${applications.id}
    where ${where} and (
      mine.requested_since is not null
      or (${kind} = 'interview' and mine.owed_since is not null)
      or (${kind} = 'screening' and not ${reviewed})
    )
    union all
    select ${applications.id}, ${candidates.id}, ${jobs.title}, coalesce(${jobStages.name}, ''),
      case when mine.owed_since is not null then 'interview' else 'other' end,
      case when mine.owed_since is not null then 'interviewFeedback' else 'requestedFeedback' end,
      coalesce(mine.owed_since, mine.requested_since)
    from ${myRequestsSql(actor)}
    inner join ${applications} on ${applications.id} = mine.application_id
    ${joins}
    left join ${jobStages} on ${jobStages.id} = ${applications.currentStageId}
    where ${where} and not exists (select 1 from ${jobStages} where ${reviewStageSql(actor)})
  ) pending`;
}

/** How many applications wait on me. Never loads them. */
export async function countReviewQueue(
  actor: WorkspaceSearchActor,
  database: Database = db,
): Promise<number> {
  if (!actorHasPermission(actor, "candidates:view")) return 0;
  const [row] = await database.execute<{ total: number }>(
    sql`select count(*)::int as total from ${pendingSql(actor)}`,
  );
  return Number(row?.total ?? 0);
}

type PendingRow = {
  application_id: string;
  candidate_id: string;
  first_name: string;
  last_name: string;
  email: string;
  avatar_url: string | null;
  github_url: string | null;
  job_title: string;
  stage_name: string;
  stage_kind: ReviewQueueItem["stageKind"];
  action: ReviewQueueItem["action"];
  age_days: number;
  total: number;
  over_week: number;
};

export async function getReviewQueue(
  actor: WorkspaceSearchActor,
  { limit }: Options = {},
): Promise<{ total: number; waitingOverWeek: number; items: ReviewQueueItem[] }> {
  if (!actorHasPermission(actor, "candidates:view")) {
    return { total: 0, waitingOverWeek: 0, items: [] };
  }
  // Whole days, as `daysSince` counts them.
  const ageDays = sql`greatest(0, floor(extract(epoch from (${new Date().toISOString()}::timestamptz - since)) / 86400))::int`;
  const [rows, gravatarEnabled] = await Promise.all([
    db.execute<PendingRow>(sql`
      select page.*, ${candidates.firstName}, ${candidates.lastName}, ${candidates.email},
        ${candidates.avatarUrl}, ${candidates.githubUrl}
      from (
        select aged.*, count(*) over () as total,
          count(*) filter (where age_days > ${WAITING_OVER_WEEK_DAYS}) over () as over_week
        from (select pending.*, ${ageDays} as age_days from ${pendingSql(actor)}) aged
        order by age_days desc, application_id
        ${limit === undefined ? sql`` : sql`limit ${Math.max(limit, 1)}`}
      ) page
      inner join ${candidates} on ${candidates.id} = page.candidate_id
      order by page.age_days desc, page.application_id
    `),
    getWorkspaceGravatarEnabled(actor.workspaceId),
  ]);
  return {
    total: Number(rows[0]?.total ?? 0),
    waitingOverWeek: Number(rows[0]?.over_week ?? 0),
    items: [...rows].slice(0, limit).map((r) => ({
      applicationId: r.application_id,
      candidateId: r.candidate_id,
      name: `${r.first_name} ${r.last_name}`,
      avatarUrl: r.avatar_url,
      avatarFallbackSrcs: candidateAvatarFallbackSrcs(r.email, r.github_url, { gravatarEnabled }),
      job: r.job_title,
      stage: r.stage_name,
      stageKind: r.stage_kind,
      action: r.action,
      ageDays: Number(r.age_days),
    })),
  };
}

/** Interview-stage applications that have no interview scheduled yet. */
export async function getNeedsScheduling(
  actor: WorkspaceSearchActor,
  { limit }: Options = {},
): Promise<{ total: number; items: SchedulingItem[] }> {
  if (!actorHasPermission(actor, "candidates:view")) return { total: 0, items: [] };
  const { joins, where } = visibleSql(actor);
  const rows = await db.execute<PendingRow>(sql`
    select page.*, ${candidates.firstName}, ${candidates.lastName}
    from (
      select aged.*, count(*) over () as total
      from (
        select ${applications.id} as application_id, ${candidates.id} as candidate_id,
          ${jobs.title} as job_title, ${jobStages.name} as stage_name,
          greatest(0, floor(extract(epoch from (${new Date().toISOString()}::timestamptz - ${enteredSql(actor)})) / 86400))::int as age_days
        from ${applications}
        ${joins}
        inner join ${jobStages} on ${reviewStageSql(actor)}
        where ${where} and ${effectiveStageKindSql(jobStages)} = 'interview'
          and not exists (select 1 from ${interviews} where ${interviews.applicationId} = ${applications.id} and ${interviews.workspaceId} = ${actor.workspaceId} and ${interviews.status} <> 'canceled')
      ) aged
      order by age_days desc, application_id
      ${limit === undefined ? sql`` : sql`limit ${Math.max(limit, 1)}`}
    ) page
    inner join ${candidates} on ${candidates.id} = page.candidate_id
    order by page.age_days desc, page.application_id
  `);
  return {
    total: Number(rows[0]?.total ?? 0),
    items: [...rows].slice(0, limit).map((r) => ({
      applicationId: r.application_id,
      candidateId: r.candidate_id,
      name: `${r.first_name} ${r.last_name}`,
      job: r.job_title,
      stage: r.stage_name,
      ageDays: Number(r.age_days),
    })),
  };
}
