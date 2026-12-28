import "server-only";

import { and, eq, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";

import {
  applications,
  candidateRequests,
  candidates,
  db,
  interviewFeedbackRequests,
  importRuns,
  interviewInvitations,
  interviews,
  jobs,
  offers,
  poolEntries,
  tasks,
} from "@harly/db";

import {
  candidateScopeSql,
  jobScopeSql,
  poolEntryScopeSql,
  taskScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getMemberPolicy } from "@/features/workspaces/member-permissions";
import type { Permission } from "@/features/workspaces/permissions";

/**
 * Role scope for surfaces that act "as" a person without a session: REST API
 * keys (as their creator) and workflows (as their creator). It answers the same
 * question `requireJobPermission` and friends answer for the dashboard, from the
 * database alone: may this member see this job, candidate, application,
 * interview, offer, task or pool entry. The predicates are the ones the
 * dashboard lists use (`features/search/scope.ts`), so every surface agrees.
 */

type Database = typeof db;

/** The member a request acts as, with their current permissions and scope. */
export type ActorAccess = WorkspaceSearchActor;

/** Records a role scope can hide. */
export type ScopedResource =
  | "job"
  | "candidate"
  | "application"
  | "interview"
  | "offer"
  | "candidateRequest"
  | "task"
  | "poolEntry"
  | "interviewInvitation"
  | "feedbackRequest"
  | "importRun";

/**
 * The actor's current access, or null when they are no longer an active member.
 * Read on every call, so a role change or removal takes effect immediately.
 */
export async function resolveActorAccess(
  workspaceId: string,
  userId: string,
  database: Database = db,
): Promise<ActorAccess | null> {
  const policy = await getMemberPolicy(workspaceId, userId, database);
  if (!policy) return null;
  return {
    workspaceId,
    userId,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

export function actorHoldsPermission(
  actor: ActorAccess,
  permission: Permission,
): boolean {
  return actor.permissions.includes(permission);
}

/**
 * Predicate over a `job_id` column: the job exists in the workspace, is not in
 * the trash, and (for a restricted actor) lies inside the actor's scope. Every
 * job-owned record (applications, interviews, offers) is judged through it.
 */
export function jobInScopeSql(
  actor: ActorAccess,
  jobIdColumn: AnyColumn,
): SQL {
  const scoped = jobScopeSql(actor);
  return sql`exists (select 1 from ${jobs} where ${jobs.id} = ${jobIdColumn} and ${jobs.workspaceId} = ${actor.workspaceId} and ${jobs.deletedAt} is null${scoped ? sql` and ${scoped}` : sql``})`;
}

/** Scorecards follow their interview, else their application, else their candidate. */
export function scorecardScopeSql(
  actor: ActorAccess,
  columns: {
    interviewId: AnyColumn;
    applicationId: AnyColumn;
    candidateId: AnyColumn;
  },
): SQL {
  const viaInterview = sql`exists (select 1 from ${interviews} where ${interviews.id} = ${columns.interviewId} and ${jobInScopeSql(actor, interviews.jobId)})`;
  const viaApplication = sql`exists (select 1 from ${applications} where ${applications.id} = ${columns.applicationId} and ${jobInScopeSql(actor, applications.jobId)})`;
  const candidateScope = candidateScopeSql(actor, columns.candidateId);
  return sql`(case when ${columns.interviewId} is not null then ${viaInterview} when ${columns.applicationId} is not null then ${viaApplication} else ${candidateScope ?? sql`true`} end)`;
}

async function exists(
  database: Database,
  query: PromiseLike<unknown[]>,
): Promise<boolean> {
  return (await query).length > 0;
}

/**
 * True when the actor may see the record. A missing record, a record in
 * another workspace, a trashed one and one outside the actor's scope all answer
 * false, so callers can reply "not found" without revealing which it was.
 */
export async function actorCanAccess(
  actor: ActorAccess,
  resource: ScopedResource,
  id: string,
  database: Database = db,
): Promise<boolean> {
  const workspaceId = actor.workspaceId;
  switch (resource) {
    case "job":
      return exists(
        database,
        database
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(
              eq(jobs.id, id),
              eq(jobs.workspaceId, workspaceId),
              isNull(jobs.deletedAt),
              jobScopeSql(actor),
            ),
          )
          .limit(1),
      );
    case "candidate":
      return exists(
        database,
        database
          .select({ id: candidates.id })
          .from(candidates)
          .where(
            and(
              eq(candidates.id, id),
              eq(candidates.workspaceId, workspaceId),
              isNull(candidates.deletedAt),
              candidateScopeSql(actor, candidates.id),
            ),
          )
          .limit(1),
      );
    case "application":
      return exists(
        database,
        database
          .select({ id: applications.id })
          .from(applications)
          .innerJoin(
            candidates,
            and(
              eq(candidates.id, applications.candidateId),
              eq(candidates.workspaceId, workspaceId),
              isNull(candidates.deletedAt),
            ),
          )
          .where(
            and(
              eq(applications.id, id),
              eq(applications.workspaceId, workspaceId),
              jobInScopeSql(actor, applications.jobId),
            ),
          )
          .limit(1),
      );
    case "interview":
      return exists(
        database,
        database
          .select({ id: interviews.id })
          .from(interviews)
          .innerJoin(
            candidates,
            and(
              eq(candidates.id, interviews.candidateId),
              eq(candidates.workspaceId, workspaceId),
              isNull(candidates.deletedAt),
            ),
          )
          .where(
            and(
              eq(interviews.id, id),
              eq(interviews.workspaceId, workspaceId),
              jobInScopeSql(actor, interviews.jobId),
            ),
          )
          .limit(1),
      );
    case "offer":
      return exists(
        database,
        database
          .select({ id: offers.id })
          .from(offers)
          .where(
            and(
              eq(offers.id, id),
              eq(offers.workspaceId, workspaceId),
              jobInScopeSql(actor, offers.jobId),
            ),
          )
          .limit(1),
      );
    case "candidateRequest":
      return exists(
        database,
        database
          .select({ id: candidateRequests.id })
          .from(candidateRequests)
          .innerJoin(offers, eq(offers.id, candidateRequests.offerId))
          .where(
            and(
              eq(candidateRequests.id, id),
              eq(candidateRequests.workspaceId, workspaceId),
              jobInScopeSql(actor, offers.jobId),
            ),
          )
          .limit(1),
      );
    case "task":
      return exists(
        database,
        database
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, id),
              eq(tasks.workspaceId, workspaceId),
              isNull(tasks.deletedAt),
              taskScopeSql(actor),
            ),
          )
          .limit(1),
      );
    case "interviewInvitation":
      return exists(
        database,
        database
          .select({ id: interviewInvitations.id })
          .from(interviewInvitations)
          .where(
            and(
              eq(interviewInvitations.id, id),
              eq(interviewInvitations.workspaceId, workspaceId),
              jobInScopeSql(actor, interviewInvitations.jobId),
            ),
          )
          .limit(1),
      );
    case "feedbackRequest":
      return exists(
        database,
        database
          .select({ id: interviewFeedbackRequests.id })
          .from(interviewFeedbackRequests)
          .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
          .innerJoin(
            applications,
            eq(applications.id, sql`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`),
          )
          .where(
            and(
              eq(interviewFeedbackRequests.id, id),
              eq(interviewFeedbackRequests.workspaceId, workspaceId),
              jobInScopeSql(actor, applications.jobId),
            ),
          )
          .limit(1),
      );
    case "importRun":
      return exists(
        database,
        database
          .select({ id: importRuns.id })
          .from(importRuns)
          .where(
            and(
              eq(importRuns.id, id),
              eq(importRuns.workspaceId, workspaceId),
              sql`exists (select 1 from ${jobs} where ${jobs.id}::text = ${importRuns.mapping}->>'jobId' and ${jobInScopeSql(actor, jobs.id)})`,
            ),
          )
          .limit(1),
      );
    case "poolEntry":
      return exists(
        database,
        database
          .select({ id: poolEntries.id })
          .from(poolEntries)
          .where(
            and(
              eq(poolEntries.id, id),
              eq(poolEntries.workspaceId, workspaceId),
              poolEntryScopeSql(actor),
            ),
          )
          .limit(1),
      );
  }
}
