"use server";

import { revalidatePath } from "next/cache";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";

export async function saveJobFeedEnabledAction(enabled: boolean): Promise<{ ok: boolean }> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const next = enabled === true;

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, jobFeedEnabled: next })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { jobFeedEnabled: next, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: next ? "settings.job_feed_enabled" : "settings.job_feed_disabled",
    severity: "info",
  });

  revalidatePath("/settings/hiring");
  return { ok: true };
}
