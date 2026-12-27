import "server-only";

import { asc, eq } from "drizzle-orm";

import { db, member } from "@harly/db";

/** The first member created the workspace; everyone later was invited. */
export async function createdWorkspace(workspaceId: string, userId: string): Promise<boolean> {
  const [first] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, workspaceId))
    .orderBy(asc(member.createdAt), asc(member.id))
    .limit(1);
  return first?.userId === userId;
}
