import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, notificationPreferences, user, workspaceSettings } from "@harly/db";

import { isValidTimeZone, UTC_TIME_ZONE } from "@/features/reports/window";

import type { CommsDatabase } from "./decide";
import type { DeliverySchedule } from "./schedule";

/** Each member's schedule, by user id: their zone, else their profile's, else the workspace's. */
export async function loadSchedules(
  workspaceId: string,
  userIds: readonly string[],
  database: CommsDatabase = db,
): Promise<Map<string, DeliverySchedule>> {
  if (userIds.length === 0) return new Map();
  const reader = database as typeof db;
  const [workspace] = await reader
    .select({ timezone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const rows = await reader
    .select({
      userId: user.id,
      profileZone: user.timezone,
      zone: notificationPreferences.timezone,
      digestMinute: notificationPreferences.digestMinute,
      digestDays: notificationPreferences.digestDays,
      quietStart: notificationPreferences.quietStart,
      quietEnd: notificationPreferences.quietEnd,
    })
    .from(user)
    .leftJoin(
      notificationPreferences,
      and(
        eq(notificationPreferences.userId, user.id),
        eq(notificationPreferences.workspaceId, workspaceId),
      ),
    )
    .where(inArray(user.id, [...userIds]));
  return new Map(
    rows.map((row) => [
      row.userId,
      {
        timeZone:
          [row.zone, row.profileZone, workspace?.timezone].find(
            (zone): zone is string => Boolean(zone) && isValidTimeZone(zone!),
          ) ?? UTC_TIME_ZONE,
        digestMinute: row.digestMinute ?? 480,
        digestDays: row.digestDays,
        quietStart: row.quietStart,
        quietEnd: row.quietEnd,
      },
    ]),
  );
}
