"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "@harly/api";
import { applications, db } from "@harly/db";

import {
  jobsAccessibleToMember,
  listMembersWithJobAccess,
  loadJobAccessTargets,
  type EligibleMember,
} from "@/features/jobs/member-access";
import { requireApplicationPermission, requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import { assignApplicationOwners, MAX_OWNER_BULK } from "./ownership";

const log = createLogger("application-owner");

const assignSchema = z.object({
  applicationIds: z.array(z.uuid()).min(1).max(MAX_OWNER_BULK),
  ownerId: z.string().min(1).nullable(),
});

export type OwnerActionResult =
  | { success: true; changed: number }
  | { success: false; error: string };

async function tooManyOwners(): Promise<{ success: false; error: string }> {
  const t = await getTranslations("server.pipeline.actions");
  return { success: false, error: t("tooManyOwnerApplications", { max: MAX_OWNER_BULK }) };
}

/** Set, change or clear the owner of one or many applications. */
export async function setApplicationOwnerAction(input: {
  applicationIds: string[];
  ownerId: string | null;
}): Promise<OwnerActionResult> {
  if (Array.isArray(input?.applicationIds) && input.applicationIds.length > MAX_OWNER_BULK) {
    return tooManyOwners();
  }
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:edit");
    const result = await assignApplicationOwners({
      workspaceId: workspace.id,
      actorUserId: user.id,
      applicationIds: parsed.data.applicationIds,
      ownerId: parsed.data.ownerId,
    });
    revalidatePath("/dashboard/pipeline");
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard");
    return { success: true, changed: result.changed.length };
  } catch (error) {
    // Permission guards and the service carry user-facing messages.
    if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
      return { success: false, error: error.message };
    }
    log.error(error, "setApplicationOwner failed");
    return { success: false, error: "Could not change the owner." };
  }
}

/**
 * Who can own all of these applications: members who can see every one of
 * their jobs. The caller must be allowed to edit them.
 */
export async function listOwnerOptionsAction(
  applicationIds: string[],
): Promise<{ success: true; members: EligibleMember[] } | { success: false; error: string }> {
  if (Array.isArray(applicationIds) && applicationIds.length > MAX_OWNER_BULK) return tooManyOwners();
  const parsed = z.array(z.uuid()).min(1).max(MAX_OWNER_BULK).safeParse(applicationIds);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:edit");
    if (parsed.data.length === 1) {
      await requireApplicationPermission("candidates:edit", parsed.data[0]!);
    }
    const rows = await db
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspace.id),
          inArray(applications.id, parsed.data),
        ),
      );
    const jobIds = [...new Set(rows.map((row) => row.jobId))];
    const targets = await loadJobAccessTargets(workspace.id, jobIds);
    if (targets.length === 0) return { success: true, members: [] };
    // Every application must be one the caller may edit, so the list cannot
    // reveal who may open a job the caller cannot.
    const reachable = await jobsAccessibleToMember({
      workspaceId: workspace.id,
      userId: user.id,
      permission: "candidates:edit",
      targets,
    });
    if (rows.length !== parsed.data.length || targets.some((job) => !reachable.has(job.id))) {
      return { success: false, error: "Application not found." };
    }
    const perJob = await Promise.all(
      targets.map((job) =>
        listMembersWithJobAccess({ workspaceId: workspace.id, job, permission: "candidates:view" }),
      ),
    );
    const [first, ...rest] = perJob;
    const common = (first ?? []).filter((candidate) =>
      rest.every((list) => list.some((entry) => entry.userId === candidate.userId)),
    );
    return { success: true, members: common };
  } catch (error) {
    log.error(error, "listOwnerOptions failed");
    return { success: false, error: error instanceof Error ? error.message : "Could not load people." };
  }
}
