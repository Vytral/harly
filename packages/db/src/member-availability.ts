import { and, eq } from "drizzle-orm";

import type { db } from "./client";
import {
  calendarBusyCache,
  calendarFeeds,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  interviewHolds,
} from "./schema";

/**
 * Remove someone's interview hours and time off in one workspace. Membership is
 * not a foreign key of these tables, so every way of removing a member calls it.
 */
export async function deleteMemberAvailability(
  database: Pick<typeof db, "delete">,
  workspaceId: string,
  userId: string,
): Promise<void> {
  await database
    .delete(interviewerAvailabilityExceptions)
    .where(
      and(
        eq(interviewerAvailabilityExceptions.workspaceId, workspaceId),
        eq(interviewerAvailabilityExceptions.userId, userId),
      ),
    );
  await database
    .delete(interviewerAvailability)
    .where(
      and(
        eq(interviewerAvailability.workspaceId, workspaceId),
        eq(interviewerAvailability.userId, userId),
      ),
    );
  await eraseMemberCalendarData(database, workspaceId, userId);
}

/**
 * What was read from someone's calendar, the times reserved in their name on
 * open booking links and, unless they are only suspended, their private
 * calendar address. For a member who leaves or loses access; hours stay.
 */
export async function eraseMemberCalendarData(
  database: Pick<typeof db, "delete">,
  workspaceId: string,
  userId: string,
  options: { keepFeed?: boolean } = {},
): Promise<void> {
  if (!options.keepFeed) {
    await database
      .delete(calendarFeeds)
      .where(and(eq(calendarFeeds.workspaceId, workspaceId), eq(calendarFeeds.userId, userId)));
  }
  await database
    .delete(calendarBusyCache)
    .where(and(eq(calendarBusyCache.workspaceId, workspaceId), eq(calendarBusyCache.userId, userId)));
  await database
    .delete(interviewHolds)
    .where(and(eq(interviewHolds.workspaceId, workspaceId), eq(interviewHolds.userId, userId)));
}
