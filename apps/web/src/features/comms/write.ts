import "server-only";

import { db, notifications } from "@harly/db";

import { REALTIME_EVENTS } from "@/server/events/registry";
import { emitRealtimeInvalidation } from "@/server/events/emit";

import type { CommsDatabase } from "./decide";
import { keepAlive } from "@harly/db/background";

export type NoticeRow = typeof notifications.$inferInsert;

/**
 * The one writer of `notifications`. It checks nothing about the recipients:
 * everything goes through `notify()`, which does. Returns how many were new.
 */
export async function writeNotices(rows: NoticeRow[], database: CommsDatabase = db) {
  if (rows.length === 0) return 0;
  const created = await (database as typeof db)
    .insert(notifications)
    .values(rows)
    .onConflictDoNothing({
      target: [notifications.workspaceId, notifications.userId, notifications.dedupeKey],
    })
    .returning({ id: notifications.id });
  for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
    keepAlive(emitRealtimeInvalidation({
      eventName: REALTIME_EVENTS.NOTIFICATIONS_INVALIDATE,
      workspaceId,
    }).catch(() => undefined), "emitRealtimeInvalidation");
  }
  return created.length;
}
