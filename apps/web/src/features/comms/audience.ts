import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";

import { candidates, db, jobHiringTeam, jobs, member, user } from "@harly/db";

import { candidateScopeSql, jobScopeSql } from "@/features/search/scope";
import { getRolePolicy } from "@/features/workspaces/member-permissions";
import type { Permission } from "@/features/workspaces/permissions";

export type ActiveMember = { userId: string; role: string; email: string };

export async function activeMembers(
  workspaceId: string,
  database: typeof db,
): Promise<ActiveMember[]> {
  return database
    .select({ userId: member.userId, role: member.role, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")));
}

export async function hiringTeams(
  workspaceId: string,
  jobIds: readonly string[],
  database: typeof db,
): Promise<Map<string, Map<string, string>>> {
  const teams = new Map<string, Map<string, string>>();
  if (jobIds.length === 0) return teams;
  const rows = await database
    .select({
      jobId: jobHiringTeam.jobId,
      userId: jobHiringTeam.userId,
      role: jobHiringTeam.role,
    })
    .from(jobHiringTeam)
    .where(
      and(eq(jobHiringTeam.workspaceId, workspaceId), inArray(jobHiringTeam.jobId, [...jobIds])),
    );
  for (const row of rows) {
    const team = teams.get(row.jobId) ?? new Map<string, string>();
    teams.set(row.jobId, team.set(row.userId, row.role));
  }
  return teams;
}

/**
 * Record id to the members who may open it: `jobs` as a job, `applicationJobs`
 * as the job of a candidate's application.
 */
export type Visibility = {
  candidates: Map<string, Set<string>>;
  jobs: Map<string, Set<string>>;
  applicationJobs: Map<string, Set<string>>;
};

/**
 * Which of `members` may open each candidate and job, by the same permission and
 * role scope the pages enforce. One query per record type, whatever the number
 * of members and records.
 */
export async function visibleRecords(
  input: {
    workspaceId: string;
    members: readonly ActiveMember[];
    candidateIds: readonly string[];
    jobIds: readonly string[];
    applicationJobIds: readonly string[];
    /** These members are assigned to the record, so `assigned` access is met. */
    assigned?: boolean;
  },
  database: typeof db,
): Promise<Visibility> {
  const result: Visibility = {
    candidates: new Map(),
    jobs: new Map(),
    applicationJobs: new Map(),
  };
  if (input.members.length === 0) return result;

  const byRole = new Map<string, string[]>();
  for (const row of input.members) {
    byRole.set(row.role, [...(byRole.get(row.role) ?? []), row.userId]);
  }
  const policies = await Promise.all(
    [...byRole].map(async ([role, userIds]) => ({
      userIds,
      ...(await getRolePolicy(input.workspaceId, role, database)),
    })),
  );

  const clauses = (permission: Permission, scopeSql: typeof jobScopeSql): SQL | undefined => {
    const allowed = policies.filter((policy) => policy.permissions.includes(permission));
    if (allowed.length === 0) return undefined;
    return or(
      ...allowed.map((policy) =>
        and(
          inArray(member.userId, policy.userIds),
          scopeSql({
            workspaceId: input.workspaceId,
            // The scope predicates only interpolate the id, so the member
            // column makes them apply to every member of the query at once.
            userId: sql`${member.userId}` as unknown as string,
            permissions: policy.permissions,
            scope: input.assigned ? { ...policy.scope, jobAccess: "all" } : policy.scope,
          }),
        ),
      ),
    );
  };

  const collect = (into: Map<string, Set<string>>, rows: { id: string; userId: string }[]) => {
    for (const row of rows) into.set(row.id, (into.get(row.id) ?? new Set()).add(row.userId));
  };

  const candidateClause = clauses("candidates:view", (actor) =>
    candidateScopeSql(actor, candidates.id),
  );
  if (input.candidateIds.length > 0 && candidateClause) {
    collect(
      result.candidates,
      await database
        .select({ id: candidates.id, userId: member.userId })
        .from(candidates)
        .innerJoin(member, eq(member.organizationId, candidates.workspaceId))
        .where(
          and(
            eq(candidates.workspaceId, input.workspaceId),
            inArray(candidates.id, [...input.candidateIds]),
            candidateClause,
          ),
        ),
    );
  }

  for (const [permission, jobIds, into] of [
    ["jobs:view", input.jobIds, result.jobs],
    ["candidates:view", input.applicationJobIds, result.applicationJobs],
  ] as const) {
    const clause = clauses(permission, jobScopeSql);
    if (jobIds.length === 0 || !clause) continue;
    collect(
      into,
      await database
        .select({ id: jobs.id, userId: member.userId })
        .from(jobs)
        .innerJoin(member, eq(member.organizationId, jobs.workspaceId))
        .where(
          and(eq(jobs.workspaceId, input.workspaceId), inArray(jobs.id, [...jobIds]), clause),
        ),
    );
  }
  return result;
}
