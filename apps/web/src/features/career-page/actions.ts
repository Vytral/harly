"use server";

import { getTranslations } from "@/i18n/server";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";

import { revalidatePublicBoard } from "@/lib/public-urls";
import { db, workspaceSettings } from "@harly/db";
import { isDemoMode } from "@harly/config";

import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-access";
import { requirePermission } from "@/features/workspaces/permissions-server";
import {
  careerPageConfigSchema,
  normalizeCareerPageConfig,
} from "@/features/career-page/config";
import { createLogger } from "@/lib/logger";
import { logAuditEvent } from "@/lib/audit-log";

const log = createLogger("career-page");

export type SaveCareerPageResult = { success: boolean; error?: string };

/**
 * Persist the career-page builder config. Guarded by `settings:edit`. The body
 * is validated + normalized before write; revalidates the public board so the
 * change is live immediately.
 */
export async function saveCareerPageConfigAction(
  rawConfig: unknown,
): Promise<SaveCareerPageResult> {
  const t = await getTranslations("server.careerPage.actions");
  let context;
  try {
    context = await requirePermission("settings:edit");
  } catch {
    return { success: false, error: t("noPermission") };
  }

  // The public board is served under the demo's own domain. Only a visitor's
  // private sandbox may publish to it (never the shared template), and a
  // sandbox board is always kept out of search indexes.
  const sandbox = isDemoMode() && (await isLiveSandboxWorkspace(context.organization.id));
  if (isDemoMode() && !sandbox) {
    return { success: false, error: t("demoDisabled") };
  }

  const parsed = careerPageConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    return { success: false, error: t("invalidFields") };
  }

  const normalized = normalizeCareerPageConfig(parsed.data);
  const config = sandbox
    ? { ...normalized, seo: { ...normalized.seo, indexable: false } }
    : normalized;
  const workspaceId = context.organization.id;

  try {
    await db
      .insert(workspaceSettings)
      .values({
        organizationId: workspaceId,
        careerPageConfig: config,
      })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        // The hiring compliance settings share this JSON column but are saved
        // from Settings > Hiring; the builder never sends them, so keep them.
        set: {
          careerPageConfig: sql`${JSON.stringify(config)}::jsonb || jsonb_strip_nulls(jsonb_build_object('compliance', ${workspaceSettings.careerPageConfig} -> 'compliance'))`,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    log.error(error, "saveCareerPageConfigAction failed");
    return { success: false, error: t("saveFailed") };
  }

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "career_page.updated",
    resourceType: "career_page",
    resourceId: workspaceId,
    metadata: {
      template: config.template,
      indexable: config.seo.indexable,
    },
  });

  revalidatePublicBoard(context.organization.slug);
  revalidatePath("/dashboard/career-page");
  return { success: true };
}
