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
  // The private calendar address and the busy times read from it.
  await database
    .delete(calendarFeeds)
    .where(and(eq(calendarFeeds.workspaceId, workspaceId), eq(calendarFeeds.userId, userId)));
  await database
    .delete(calendarBusyCache)
    .where(and(eq(calendarBusyCache.workspaceId, workspaceId), eq(calendarBusyCache.userId, userId)));
  // Times reserved in their name on open booking links.
  await database
    .delete(interviewHolds)
    .where(and(eq(interviewHolds.workspaceId, workspaceId), eq(interviewHolds.userId, userId)));
}
