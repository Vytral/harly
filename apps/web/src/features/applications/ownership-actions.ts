"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "@harly/api";
import { applications, db } from "@harly/db";

import {
  listMembersWithJobAccess,
  loadJobAccessTargets,
  type EligibleMember,
} from "@/features/jobs/member-access";
import { requireApplicationPermission, requirePermission } from "@/features/workspaces/permissions-server";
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

/** Set, change or clear the owner of one or many applications. */
export async function setApplicationOwnerAction(input: {
  applicationIds: string[];
  ownerId: string | null;
}): Promise<OwnerActionResult> {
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
  const parsed = z.array(z.uuid()).min(1).max(MAX_OWNER_BULK).safeParse(applicationIds);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace } = await requirePermission("candidates:edit");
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
