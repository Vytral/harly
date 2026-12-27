import "server-only";

import { and, asc, eq, gt } from "drizzle-orm";

import { db, member, user } from "@harly/db";

/** Active members, with only what an integration needs to address them. */
export function listMembersForApi(input: {
  workspaceId: string;
  after?: string;
  limit: number;
}) {
  return db
    .select({
      id: member.userId,
      name: user.name,
      email: user.email,
      role: member.role,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, input.workspaceId),
        eq(member.status, "active"),
        input.after ? gt(member.userId, input.after) : undefined,
      ),
    )
    .orderBy(asc(member.userId))
    .limit(input.limit + 1);
}
