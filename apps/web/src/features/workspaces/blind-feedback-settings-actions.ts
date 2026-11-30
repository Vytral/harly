"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { assertNotDemo } from "@/features/demo/assert-not-demo";

export type BlindFeedbackActionResult = { ok: boolean; error?: string };

const saveSchema = z.object({ enabled: z.boolean() });

/**
 * Turns blind feedback on or off. While on, an interviewer sees other
 * people's scorecards on an application only after submitting their own;
 * owners, admins and roles that edit jobs always see everything. Requires
 * settings:edit.
 */
export async function saveBlindFeedbackEnabledAction(
  enabled: boolean,
): Promise<BlindFeedbackActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.blindFeedbackSettingsActions");

  const parsed = saveSchema.safeParse({ enabled });
  if (!parsed.success) return { ok: false, error: t("invalidSetting") };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, blindFeedbackEnabled: parsed.data.enabled })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { blindFeedbackEnabled: parsed.data.enabled, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: parsed.data.enabled ? "settings.blind_feedback_enabled" : "settings.blind_feedback_disabled",
    severity: "info",
  });

  revalidatePath("/settings");
  return { ok: true };
}
