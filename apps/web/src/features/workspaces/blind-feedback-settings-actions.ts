"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import type { BlindFeedbackMode } from "@/features/scorecards/blind-mode";
import { logAuditEvent } from "@/lib/audit-log";
import { assertNotDemo } from "@/features/demo/assert-not-demo";

export type BlindFeedbackActionResult = { ok: boolean; error?: string };

const saveSchema = z.object({ mode: z.enum(["off", "standard", "strict"]) });

/**
 * Who sees other people's scorecards and the automatic score before giving
 * their own feedback: nobody is blinded (`off`), interviewers are (`standard`;
 * owners, admins and roles that edit jobs see everything), or anyone who owes
 * feedback is (`strict`). Requires settings:edit.
 */
export async function saveBlindFeedbackModeAction(
  mode: BlindFeedbackMode,
): Promise<BlindFeedbackActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.blindFeedbackSettingsActions");

  const parsed = saveSchema.safeParse({ mode });
  if (!parsed.success) return { ok: false, error: t("invalidSetting") };

  const values = {
    blindFeedbackEnabled: parsed.data.mode !== "off",
    blindFeedbackStrict: parsed.data.mode === "strict",
  };
  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, ...values })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { ...values, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: values.blindFeedbackEnabled ? "settings.blind_feedback_enabled" : "settings.blind_feedback_disabled",
    metadata: { mode: parsed.data.mode },
    severity: "info",
  });

  revalidatePath("/settings");
  return { ok: true };
}
