import "server-only";

import { eq, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";

import { teamEmailDeliveryStatus } from "./delivery-status";
import { NOTIFICATION_CATEGORIES, type NotificationCategory } from "./kinds";
import { categoriesSchema, categoryOptions } from "./preferences";
import type { CategoryPreferences } from "./settings";

export type TeamDefaults = {
  categories: CategoryPreferences;
  options: Record<NotificationCategory, ReturnType<typeof categoryOptions>>;
  delivery: { scheduled: boolean; everScheduled: boolean };
};

export async function getTeamNotificationDefaults(): Promise<TeamDefaults> {
  const { organization } = await requirePermission("settings:edit");
  const [row] = await db
    .select({ categories: workspaceSettings.teamNotificationDefaults })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organization.id))
    .limit(1);
  return {
    categories: (row?.categories ?? {}) as CategoryPreferences,
    options: Object.fromEntries(
      NOTIFICATION_CATEGORIES.map((category) => [category, categoryOptions(category)]),
    ) as TeamDefaults["options"],
    delivery: await teamEmailDeliveryStatus(),
  };
}

/**
 * Replace the workspace's defaults, only if they are still `from`: two admins
 * must not overwrite each other unseen. Empty is stored as NULL, the built-in
 * rules. Members' own choices are not touched.
 */
export async function saveTeamNotificationDefaults(input: {
  from: CategoryPreferences;
  to: CategoryPreferences;
}): Promise<{ ok: boolean; categories: CategoryPreferences }> {
  const context = await requirePermission("settings:edit");
  const parsed = categoriesSchema.safeParse(input.to);
  if (!parsed.success) throw ApiError.unprocessable(parsed.error.issues[0]!.message);
  const workspaceId = context.organization.id;
  const next = Object.keys(parsed.data).length > 0 ? (parsed.data as CategoryPreferences) : null;
  const unchanged = sql`coalesce(${workspaceSettings.teamNotificationDefaults}, '{}'::jsonb) = ${JSON.stringify(input.from)}::jsonb`;
  const saved = await db.transaction(async (tx) => {
    await tx
      .insert(workspaceSettings)
      .values({ organizationId: workspaceId })
      .onConflictDoNothing({ target: workspaceSettings.organizationId });
    const rows = await tx
      .update(workspaceSettings)
      .set({ teamNotificationDefaults: next, updatedAt: new Date() })
      .where(sql`${eq(workspaceSettings.organizationId, workspaceId)} and ${unchanged}`)
      .returning({ id: workspaceSettings.organizationId });
    return rows.length > 0;
  });
  if (saved) {
    await logAuditEvent({
      workspaceId,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "settings.team_notification_defaults_updated",
      severity: "info",
      metadata: { categories: Object.keys(next ?? {}).join(",") || "built-in" },
    });
  }
  const [row] = await db
    .select({ categories: workspaceSettings.teamNotificationDefaults })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return { ok: saved, categories: (row?.categories ?? {}) as CategoryPreferences };
}
