import "server-only";

import { eq } from "drizzle-orm";

import { db, user as users, workspaceSettings } from "@harly/db";

import { isValidTimeZone, UTC_TIME_ZONE } from "@/features/reports/window";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { teamEmailDeliveryStatus } from "./delivery-status";
import { getMyNotificationPreferences, type MyNotificationPreferences } from "./preferences";

export type FallbackZone = { timeZone: string; from: "profile" | "workspace" | "utc" };

export type NotificationScreen = {
  preferences: MyNotificationPreferences;
  delivery: { scheduled: boolean; everScheduled: boolean };
  /** The zone used when the member chose none; the order of `loadSchedules`. */
  fallbackZone: FallbackZone;
};

/** Everything the signed-in member's own screen needs. Reads only. */
export async function getMyNotificationScreen(): Promise<NotificationScreen> {
  const { organization, user } = await getWorkspaceContext();
  const [preferences, delivery, [profile], [workspace]] = await Promise.all([
    getMyNotificationPreferences(),
    teamEmailDeliveryStatus(),
    db.select({ zone: users.timezone }).from(users).where(eq(users.id, user.id)).limit(1),
    db
      .select({ zone: workspaceSettings.timezone })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, organization.id))
      .limit(1),
  ]);
  const usable = (zone: string | null | undefined): zone is string =>
    Boolean(zone) && isValidTimeZone(zone!);
  return {
    preferences,
    delivery,
    fallbackZone: usable(profile?.zone)
      ? { timeZone: profile.zone, from: "profile" }
      : usable(workspace?.zone)
        ? { timeZone: workspace.zone, from: "workspace" }
        : { timeZone: UTC_TIME_ZONE, from: "utc" },
  };
}
