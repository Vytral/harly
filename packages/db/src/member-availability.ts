import { and, eq } from "drizzle-orm";

import type { db } from "./client";
import {
  interviewerAvailability,
  interviewerAvailabilityExceptions,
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
}
