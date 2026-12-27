import "server-only";

import { and, eq } from "drizzle-orm";

import { db, jobHiringTeam, jobs, member, user } from "@harly/db";

import type { HiringTeamRole } from "@/features/jobs/hiring-team-data";
import { logAuditEvent } from "@/lib/audit-log";
import { notify } from "@/features/comms/notify";

/**
 * Hiring team writes, without a session: the dashboard actions and the REST API
 * authorize first and then share these rules.
 */

export type HiringTeamFailure = "memberNotInWorkspace" | "lastRecruiter";
type Actor = { userId: string; email?: string };
type Target = { workspaceId: string; jobId: string };

class LastRecruiter extends Error {}

function teamWhere(target: Target) {
  return and(
    eq(jobHiringTeam.workspaceId, target.workspaceId),
    eq(jobHiringTeam.jobId, target.jobId),
  );
}

export function listHiringTeamForApi(target: Target) {
  return db
    .select({
      userId: jobHiringTeam.userId,
      name: user.name,
      email: user.email,
      role: jobHiringTeam.role,
    })
    .from(jobHiringTeam)
    .innerJoin(user, eq(user.id, jobHiringTeam.userId))
    .where(teamWhere(target))
    .orderBy(user.name, jobHiringTeam.userId);
}

/** Add an active member, or change their role. They are told they were added. */
export async function setHiringTeamMember(
  input: Target & { userId: string; role: HiringTeamRole; actor: Actor },
): Promise<{ ok: true } | { ok: false; code: HiringTeamFailure }> {
  const [active] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, input.workspaceId),
        eq(member.userId, input.userId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  if (!active) return { ok: false, code: "memberNotInWorkspace" };

  try {
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ userId: jobHiringTeam.userId, role: jobHiringTeam.role })
        .from(jobHiringTeam)
        .where(teamWhere(input))
        .for("update");
      const current = rows.find((row) => row.userId === input.userId);
      if (current && current.role === "recruiter" && input.role !== "recruiter") {
        const otherRecruiters = rows.filter(
          (row) => row.userId !== input.userId && row.role === "recruiter",
        );
        if (otherRecruiters.length === 0) throw new LastRecruiter();
      }
      await tx
        .insert(jobHiringTeam)
        .values({
          workspaceId: input.workspaceId,
          jobId: input.jobId,
          userId: input.userId,
          role: input.role,
        })
        .onConflictDoUpdate({
          target: [jobHiringTeam.jobId, jobHiringTeam.userId],
          set: { role: input.role },
        });
    });
  } catch (error) {
    if (error instanceof LastRecruiter) return { ok: false, code: "lastRecruiter" };
    throw error;
  }

  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actor.userId,
    actorEmail: input.actor.email,
    action: "hiring_team.member_added",
    resourceType: "job",
    resourceId: input.jobId,
    severity: "info",
    metadata: { userId: input.userId, role: input.role },
  });
  if (input.userId !== input.actor.userId) {
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(eq(jobs.id, input.jobId))
      .limit(1);
    await notify(
      {
        workspaceId: input.workspaceId,
        // The recipients are already without the actor where they should be.
        actorUserId: null,
        actorId: input.actor.userId,
        surface: "system",
        event: { kind: "team", type: "assignment", jobId: input.jobId, recipients: [input.userId] },
        notificationType: "job.team_added",
        title: `You joined the hiring team: ${job?.title ?? ""}`.trim(),
        href: `/dashboard/jobs/${input.jobId}`,
        metadata: { jobId: input.jobId, role: input.role },
        copy: { key: "jobTeamAdded", values: { jobTitle: job?.title ?? "" } },
        dedupeKey: `job-team:${input.jobId}:${input.userId}:${input.role}`,
      },
    );
  }
  return { ok: true };
}

async function removeWhere(
  target: Target,
  matches: (row: { id: string; userId: string }) => boolean,
): Promise<
  { ok: true; removedId: string | null } | { ok: false; code: "lastRecruiter" }
> {
  try {
    const removedId = await db.transaction(async (tx) => {
      const rows = await tx
        .select({
          id: jobHiringTeam.id,
          userId: jobHiringTeam.userId,
          role: jobHiringTeam.role,
        })
        .from(jobHiringTeam)
        .where(teamWhere(target))
        .for("update");
      const current = rows.find(matches);
      if (!current) return null;
      // A job always keeps one recruiter: someone accountable for it.
      if (
        current.role === "recruiter" &&
        rows.every((row) => row.id === current.id || row.role !== "recruiter")
      ) {
        throw new LastRecruiter();
      }
      await tx.delete(jobHiringTeam).where(eq(jobHiringTeam.id, current.id));
      return current.id;
    });
    return { ok: true, removedId };
  } catch (error) {
    if (error instanceof LastRecruiter) return { ok: false, code: "lastRecruiter" };
    throw error;
  }
}

async function auditRemoval(
  target: Target,
  actor: Actor,
  metadata: Record<string, string>,
) {
  await logAuditEvent({
    workspaceId: target.workspaceId,
    actorId: actor.userId,
    actorEmail: actor.email,
    action: "hiring_team.member_removed",
    resourceType: "job",
    resourceId: target.jobId,
    severity: "info",
    metadata,
  });
}

/** Remove by team row id, as the dashboard names it. */
export async function removeHiringTeamRow(
  input: Target & { id: string; actor: Actor },
): Promise<{ ok: true } | { ok: false; code: "lastRecruiter" }> {
  const outcome = await removeWhere(input, (row) => row.id === input.id);
  if (!outcome.ok) return outcome;
  await auditRemoval(input, input.actor, { memberId: input.id });
  return { ok: true };
}

/** Remove by user id. Repeating it changes and records nothing. */
export async function removeHiringTeamUser(
  input: Target & { userId: string; actor: Actor },
): Promise<
  { ok: true; removed: boolean } | { ok: false; code: "lastRecruiter" }
> {
  const outcome = await removeWhere(input, (row) => row.userId === input.userId);
  if (!outcome.ok) return outcome;
  if (outcome.removedId) {
    await auditRemoval(input, input.actor, {
      memberId: outcome.removedId,
      userId: input.userId,
    });
  }
  return { ok: true, removed: outcome.removedId !== null };
}
