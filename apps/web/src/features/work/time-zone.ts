import "server-only";

import { eq } from "drizzle-orm";

import { db, user } from "@harly/db";

import { ownerTimeZoneSql } from "@/features/tasks/follow-up-sql";

/**
 * The zone that says what "today" is for this person: their notification
 * setting, else their profile, else the workspace, else UTC.
 */
export async function personTimeZone(workspaceId: string, userId: string): Promise<string> {
  const [row] = await db
    .select({ zone: ownerTimeZoneSql(workspaceId, user.id) })
    .from(user)
    .where(eq(user.id, userId));
  return row?.zone ?? "UTC";
}
