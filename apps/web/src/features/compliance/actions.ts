"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { revalidatePublicBoard } from "@/lib/public-urls";

import { hiringComplianceSettingsSchema, type HiringComplianceSettings } from "./config";
import { getWorkspaceHiringCompliance } from "./data";

export type ComplianceSettingsResult = { ok: boolean; error?: string };

/**
 * Save one part of the compliance settings. Only the `compliance` key of the
 * career page config is written, so the career page builder and this card
 * never overwrite each other.
 */
export async function saveHiringComplianceSettingsAction(
  input: Partial<HiringComplianceSettings>,
): Promise<ComplianceSettingsResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.compliance.actions");

  const current = await getWorkspaceHiringCompliance(context.organization.id);
  const parsed = hiringComplianceSettingsSchema.safeParse({
    selfIdentification: input.selfIdentification ?? current.selfIdentification,
    notices: input.notices ?? current.notices,
  });
  if (!parsed.success) return { ok: false, error: t("invalidSettings") };
  const next = parsed.data;
  const json = JSON.stringify(next);

  try {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: context.organization.id, careerPageConfig: { compliance: next } })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: {
          careerPageConfig: sql`jsonb_set(coalesce(${workspaceSettings.careerPageConfig}, '{}'::jsonb), '{compliance}', ${json}::jsonb, true)`,
          updatedAt: new Date(),
        },
      });
  } catch {
    return { ok: false, error: t("saveFailed") };
  }

  const changed: string[] = [];
  if (input.selfIdentification) changed.push("self_identification");
  if (input.notices) changed.push("notices");
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.hiring_compliance_updated",
    severity: "info",
    metadata: {
      changed,
      selfIdentificationEnabled: next.selfIdentification.enabled,
      selfIdentificationRegion: next.selfIdentification.region,
      notices: Object.fromEntries(
        Object.entries(next.notices).map(([kind, notice]) => [kind, notice.enabled]),
      ),
    },
  });

  revalidatePath("/settings/hiring");
  revalidatePublicBoard(context.organization.slug);
  return { ok: true };
}
