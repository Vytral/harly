"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { logAuditEvent } from "@/lib/audit-log";

export type DefaultJobVisibilityActionResult = { ok: boolean; error?: string };

const saveSchema = z.enum(["public", "internal"]);

export async function saveDefaultJobVisibilityAction(
  visibility: "public" | "internal",
): Promise<DefaultJobVisibilityActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.jobVisibilitySettingsActions");
  const parsed = saveSchema.safeParse(visibility);
  if (!parsed.success) return { ok: false, error: t("invalidSetting") };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, defaultJobVisibility: parsed.data })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { defaultJobVisibility: parsed.data, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: `settings.default_job_visibility_${parsed.data}`,
    severity: "info",
  });

  revalidatePath("/settings");
  return { ok: true };
}
