"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";

import {
  db,
  jobHiringTeam,
  jobs,
  member as workspaceMembers,
} from "@harly/db";
import { requireJobPermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { getTranslations } from "@/i18n/server";
import { createNotification } from "@/server/notify/inbox";

import type { HiringTeamRole } from "@/features/jobs/hiring-team-data";
import type { JobActionErrorKey } from "@/features/jobs/action-errors";

type Result = {
  success: boolean;
  error?: string;
  code?: JobActionErrorKey;
};

async function failure(code: JobActionErrorKey): Promise<Result> {
  const t = await getTranslations("jobs.errors");
  return { success: false, error: t(code), code };
}

const HIRING_TEAM_ROLES = new Set<HiringTeamRole>([
  "recruiter",
  "hiring_manager",
  "interviewer",
]);

/**
 * The permission guard throws for "not allowed" and "not found" alike. That is
 * reported as such, so a refused change is never mistaken for a failed save;
 * anything the database does afterwards is not swallowed.
 */
async function guard(jobId: string) {
  try {
    return await requireJobPermission("hiring_team:manage", jobId);
  } catch {
    return null;
  }
}

class LastRecruiter extends Error {}

/**
 * Add a member (or change their role if they are already on the team). Only an
 * active workspace member can join, and they are told they were added.
 */
export async function addHiringTeamMember(input: {
  jobId: string;
  userId: string;
  role: HiringTeamRole;
}): Promise<Result> {
  const context = await guard(input.jobId);
  if (!context) return failure("notPermitted");
  if (!HIRING_TEAM_ROLES.has(input.role)) {
    return failure("invalidHiringTeamRole");
  }

  const [member] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.organizationId, context.organization.id),
        eq(workspaceMembers.userId, input.userId),
        eq(workspaceMembers.status, "active"),
      ),
    )
    .limit(1);
  if (!member) return failure("memberNotInWorkspace");

  try {
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: jobHiringTeam.id, userId: jobHiringTeam.userId, role: jobHiringTeam.role })
        .from(jobHiringTeam)
        .where(
          and(
            eq(jobHiringTeam.workspaceId, context.organization.id),
            eq(jobHiringTeam.jobId, input.jobId),
          ),
        )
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
          workspaceId: context.organization.id,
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
    if (error instanceof LastRecruiter) return failure("lastRecruiter");
    throw error;
  }

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "hiring_team.member_added",
    resourceType: "job",
    resourceId: input.jobId,
    severity: "info",
    metadata: { userId: input.userId, role: input.role },
  });
  if (input.userId !== context.user.id) {
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(eq(jobs.id, input.jobId))
      .limit(1);
    await createNotification({
      workspaceId: context.organization.id,
      recipientIds: [input.userId],
      actorId: context.user.id,
      type: "job.team_added",
      title: `You joined the hiring team: ${job?.title ?? ""}`.trim(),
      href: `/dashboard/jobs/${input.jobId}`,
      metadata: { jobId: input.jobId, role: input.role },
      copy: { key: "jobTeamAdded", values: { jobTitle: job?.title ?? "" } },
      dedupeKey: `job-team:${input.jobId}:${input.userId}:${input.role}`,
    });
  }
  revalidatePath(`/dashboard/jobs/${input.jobId}`);
  return { success: true };
}

export async function updateHiringTeamRole(input: {
  id: string;
  jobId: string;
  role: HiringTeamRole;
}): Promise<Result> {
  const context = await guard(input.jobId);
  if (!context) return failure("notPermitted");
  if (!HIRING_TEAM_ROLES.has(input.role)) {
    return failure("invalidHiringTeamRole");
  }

  try {
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: jobHiringTeam.id, role: jobHiringTeam.role })
        .from(jobHiringTeam)
        .where(
          and(
            eq(jobHiringTeam.workspaceId, context.organization.id),
            eq(jobHiringTeam.jobId, input.jobId),
          ),
        )
        .for("update");
      const current = rows.find((row) => row.id === input.id);
      if (!current) throw new Error("team member not found");
      if (
        current.role === "recruiter" &&
        input.role !== "recruiter" &&
        rows.every((row) => row.id === input.id || row.role !== "recruiter")
      ) {
        throw new LastRecruiter();
      }
      await tx
        .update(jobHiringTeam)
        .set({ role: input.role })
        .where(eq(jobHiringTeam.id, input.id));
    });
  } catch (error) {
    if (error instanceof LastRecruiter) return failure("lastRecruiter");
    if (error instanceof Error && error.message === "team member not found") {
      return failure("updateRoleFailed");
    }
    throw error;
  }

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "hiring_team.role_updated",
    resourceType: "job",
    resourceId: input.jobId,
    severity: "info",
    metadata: { memberId: input.id, role: input.role },
  });
  revalidatePath(`/dashboard/jobs/${input.jobId}`);
  return { success: true };
}

export async function removeHiringTeamMember(input: {
  id: string;
  jobId: string;
}): Promise<Result> {
  const context = await guard(input.jobId);
  if (!context) return failure("notPermitted");

  try {
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: jobHiringTeam.id, role: jobHiringTeam.role })
        .from(jobHiringTeam)
        .where(
          and(
            eq(jobHiringTeam.workspaceId, context.organization.id),
            eq(jobHiringTeam.jobId, input.jobId),
          ),
        )
        .for("update");
      const current = rows.find((row) => row.id === input.id);
      if (!current) return;
      // A job always keeps one recruiter: someone accountable for it.
      if (
        current.role === "recruiter" &&
        rows.every((row) => row.id === input.id || row.role !== "recruiter")
      ) {
        throw new LastRecruiter();
      }
      await tx.delete(jobHiringTeam).where(eq(jobHiringTeam.id, input.id));
    });
  } catch (error) {
    if (error instanceof LastRecruiter) return failure("lastRecruiter");
    throw error;
  }

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "hiring_team.member_removed",
    resourceType: "job",
    resourceId: input.jobId,
    severity: "info",
    metadata: { memberId: input.id },
  });
  revalidatePath(`/dashboard/jobs/${input.jobId}`);
  return { success: true };
}
