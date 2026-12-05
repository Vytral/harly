"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { assertNotDemo } from "@/features/demo/assert-not-demo";

export type ResumePhotoSettingsActionResult = { ok: boolean; error?: string };

const saveSchema = z.object({ enabled: z.boolean() });

/**
 * Turns the use of the portrait found in a candidate's resume on or off for
 * the workspace. Requires settings:edit, held by owners and admins.
 */
export async function saveResumePhotoEnabledAction(
  enabled: boolean,
): Promise<ResumePhotoSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.resumePhotoSettingsActions");

  const parsed = saveSchema.safeParse({ enabled });
  if (!parsed.success) return { ok: false, error: t("invalidSetting") };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, useResumePhoto: parsed.data.enabled })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { useResumePhoto: parsed.data.enabled, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: parsed.data.enabled ? "settings.resume_photo_enabled" : "settings.resume_photo_disabled",
    severity: "info",
  });

  revalidatePath("/settings");
  return { ok: true };
}
