import "server-only";

import { and, asc, count, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidates,
  db,
  effectiveStageKind,
  isTerminalStageKind,
  jobStages,
  jobs,
  user as authUsers,
  type StageKind,
} from "@harly/db";

import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";

/**
 * Data behind the job overview page. Every function resolves the caller's
 * permissions and role scope itself and returns nothing for a job outside it,
 * so the page can render whatever comes back.
 */

async function jobInScope(actor: WorkspaceSearchActor, jobId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(eq(jobs.id, jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .limit(1);
  return Boolean(row);
}

/** A live (not trashed) candidate; trashed ones leave every count, like the board. */
const liveCandidate = (workspaceId: string) =>
  exists(
    db
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, applications.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      ),
  );

export type JobOverviewCounts = {
  applications: number;
  active: number;
  hired: number;
  rejected: number;
  withdrawn: number;
  newThisWeek: number;
};

/** Applications of one job by outcome. Needs only the job to be visible. */
export async function getJobOverviewCounts(jobId: string): Promise<JobOverviewCounts | null> {
  const actor = await resolveSearchActor();
  if (!(await jobInScope(actor, jobId))) return null;
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [row] = await db
    .select({
      total: count(),
      active: sql<number>`count(*) filter (where ${applications.status} = 'active')::int`,
      hired: sql<number>`count(*) filter (where ${applications.status} = 'hired')::int`,
      rejected: sql<number>`count(*) filter (where ${applications.status} = 'rejected')::int`,
      withdrawn: sql<number>`count(*) filter (where ${applications.status} = 'withdrawn')::int`,
      newThisWeek: sql<number>`count(*) filter (where ${applications.appliedAt} >= ${weekAgo}::timestamptz)::int`,
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.jobId, jobId),
        liveCandidate(actor.workspaceId),
      ),
    );
  return {
    applications: row?.total ?? 0,
    active: row?.active ?? 0,
    hired: row?.hired ?? 0,
    rejected: row?.rejected ?? 0,
    withdrawn: row?.withdrawn ?? 0,
    newThisWeek: row?.newThisWeek ?? 0,
  };
}

export type JobOverviewStage = {
  id: string;
  name: string;
  kind: StageKind;
  color: string | null;
  /** Active applications currently in the stage. */
  count: number;
};

/** Active applications per working stage of the job, in pipeline order. Needs `candidates:view`. */
export async function getJobStageBreakdown(jobId: string): Promise<JobOverviewStage[]> {
  const actor = await resolveSearchActor();
  if (!actorHasPermission(actor, "candidates:view")) return [];
  if (!(await jobInScope(actor, jobId))) return [];
  const rows = await db
    .select({
      id: jobStages.id,
      name: jobStages.name,
      kind: jobStages.kind,
      color: jobStages.color,
      value: count(applications.id),
    })
    .from(jobStages)
    .leftJoin(
      applications,
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.currentStageId, jobStages.id),
        eq(applications.status, "active"),
        liveCandidate(actor.workspaceId),
      ),
    )
    .where(
      and(eq(jobStages.workspaceId, actor.workspaceId), eq(jobStages.jobId, jobId), isNull(jobStages.archivedAt)),
    )
    .groupBy(jobStages.id)
    .orderBy(asc(jobStages.order));
  // Terminal lanes (hired, rejected, withdrawn) are outcomes, not places to wait in.
  return rows
    .map((row) => ({ ...row, kind: effectiveStageKind(row) }))
    .filter((row) => !isTerminalStageKind(row.kind))
    .map((row) => ({ id: row.id, name: row.name, kind: row.kind, color: row.color, count: row.value }));
}

export type JobActivityItem = {
  id: string;
  type: string;
  candidateId: string;
  applicationId: string;
  candidateName: string;
  candidateAvatarUrl: string | null;
  stageName: string | null;
  actorName: string | null;
  createdAt: Date;
};

/** The application events a recruiter wants on the overview; the rest stays on the candidate profile. */
const OVERVIEW_ACTIVITY_TYPES = [
  "application.created",
  "stage.changed",
  "application.hired",
  "application.rejected",
] as const;

/** Latest movement on the job's applications. Needs `candidates:view`. */
export async function listJobRecentActivity(jobId: string, limit = 8): Promise<JobActivityItem[]> {
  const actor = await resolveSearchActor();
  if (!actorHasPermission(actor, "candidates:view")) return [];
  if (!(await jobInScope(actor, jobId))) return [];

  const rows = await db
    .select({
      id: activityEvents.id,
      type: activityEvents.type,
      metadata: activityEvents.metadata,
      createdAt: activityEvents.createdAt,
      actorName: authUsers.name,
      applicationId: applications.id,
      candidateId: candidates.id,
      first: candidates.firstName,
      last: candidates.lastName,
      avatarUrl: candidates.avatarUrl,
    })
    .from(activityEvents)
    .innerJoin(
      applications,
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.id, activityEvents.entityId),
        eq(applications.jobId, jobId),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .leftJoin(authUsers, eq(authUsers.id, activityEvents.actorId))
    .where(
      and(
        eq(activityEvents.workspaceId, actor.workspaceId),
        eq(activityEvents.entityType, "application"),
        inArray(activityEvents.type, [...OVERVIEW_ACTIVITY_TYPES]),
      ),
    )
    .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
    .limit(limit);

  const stageIds = rows
    .map((row) => (row.metadata as { toStageId?: unknown } | null)?.toStageId)
    .filter((id): id is string => typeof id === "string");
  const stageNames = new Map(
    stageIds.length
      ? (
          await db
            .select({ id: jobStages.id, name: jobStages.name })
            .from(jobStages)
            .where(and(eq(jobStages.workspaceId, actor.workspaceId), inArray(jobStages.id, stageIds)))
        ).map((stage) => [stage.id, stage.name])
      : [],
  );

  return rows.map((row) => {
    const toStageId = (row.metadata as { toStageId?: unknown } | null)?.toStageId;
    return {
      id: row.id,
      type: row.type,
      candidateId: row.candidateId,
      applicationId: row.applicationId,
      candidateName: `${row.first} ${row.last}`.trim(),
      candidateAvatarUrl: row.avatarUrl,
      stageName: typeof toStageId === "string" ? (stageNames.get(toStageId) ?? null) : null,
      actorName: row.actorName,
      createdAt: row.createdAt,
    };
  });
}
