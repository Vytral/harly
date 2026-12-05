import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  db,
  jobHiringTeam,
  jobs,
  member,
  user,
} from "@harly/db";

import { jobVisibleUnderScope } from "@/features/search/scope";
import type { Permission } from "@/features/workspaces/permissions";
import { getRolePolicy } from "@/features/workspaces/permissions-server";

/**
 * Who can do what on which job, for a user other than the current session
 * (an owner to assign, a teammate to ask for feedback). The same rule as
 * `requireJobPermission`: the role holds the permission, the job is inside the
 * role's department/region lists, and `assigned` access needs a hiring-team row.
 */

export type MemberPolicy = Awaited<ReturnType<typeof getRolePolicy>>;

export type JobAccessTarget = {
  id: string;
  department: string | null;
  region: string | null;
};

/** The policy of an active member, or null when the user is not an active member. */
export async function getActiveMemberPolicy(
  workspaceId: string,
  userId: string,
): Promise<MemberPolicy | null> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  if (!row) return null;
  return getRolePolicy(workspaceId, row.role);
}

/** Live jobs of the workspace, with the fields the scope rule reads. */
export async function loadJobAccessTargets(
  workspaceId: string,
  jobIds: readonly string[],
): Promise<JobAccessTarget[]> {
  const unique = [...new Set(jobIds)];
  if (unique.length === 0) return [];
  return db
    .select({
      id: jobs.id,
      department: jobs.department,
      region: jobs.jobLocationRegion,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        inArray(jobs.id, unique),
        isNull(jobs.deletedAt),
      ),
    );
}

/**
 * The jobs among `targets` the member may use `permission` on. A member who is
 * inactive, or whose role lacks the permission, gets an empty set.
 */
export async function jobsAccessibleToMember(input: {
  workspaceId: string;
  userId: string;
  permission: Permission;
  targets: readonly JobAccessTarget[];
}): Promise<Set<string>> {
  const policy = await getActiveMemberPolicy(input.workspaceId, input.userId);
  if (!policy || !policy.permissions.includes(input.permission)) return new Set();
  if (input.targets.length === 0) return new Set();
  const assigned = new Set(
    (
      await db
        .select({ jobId: jobHiringTeam.jobId })
        .from(jobHiringTeam)
        .where(
          and(
            eq(jobHiringTeam.workspaceId, input.workspaceId),
            eq(jobHiringTeam.userId, input.userId),
            inArray(
              jobHiringTeam.jobId,
              input.targets.map((target) => target.id),
            ),
          ),
        )
    ).map((row) => row.jobId),
  );
  return new Set(
    input.targets
      .filter((target) =>
        jobVisibleUnderScope(
          policy.scope,
          { department: target.department, region: target.region },
          assigned.has(target.id),
        ),
      )
      .map((target) => target.id),
  );
}

export type EligibleMember = { userId: string; name: string; email: string };

/**
 * Active members who hold `permission` and can see the job: the pool a
 * recruiter picks an owner or a feedback reviewer from.
 */
export async function listMembersWithJobAccess(input: {
  workspaceId: string;
  job: JobAccessTarget;
  permission: Permission;
}): Promise<EligibleMember[]> {
  const [members, team] = await Promise.all([
    db
      .select({
        userId: member.userId,
        role: member.role,
        name: user.name,
        email: user.email,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(member.organizationId, input.workspaceId),
          eq(member.status, "active"),
        ),
      )
      .orderBy(user.name),
    db
      .select({ userId: jobHiringTeam.userId })
      .from(jobHiringTeam)
      .where(
        and(
          eq(jobHiringTeam.workspaceId, input.workspaceId),
          eq(jobHiringTeam.jobId, input.job.id),
        ),
      ),
  ]);
  const assigned = new Set(team.map((row) => row.userId));
  const policies = new Map<string, MemberPolicy>();
  const eligible: EligibleMember[] = [];
  for (const row of members) {
    let policy = policies.get(row.role);
    if (!policy) {
      policy = await getRolePolicy(input.workspaceId, row.role);
      policies.set(row.role, policy);
    }
    if (!policy.permissions.includes(input.permission)) continue;
    if (
      !jobVisibleUnderScope(
        policy.scope,
        { department: input.job.department, region: input.job.region },
        assigned.has(row.userId),
      )
    ) {
      continue;
    }
    eligible.push({ userId: row.userId, name: row.name, email: row.email });
  }
  return eligible;
}
