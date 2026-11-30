import { randomUUID } from "node:crypto";

import { db, member, user } from "@harly/db";

/** A synthetic user who is an active member of the workspace with the given role key. */
export async function addMember(workspaceId: string, roleKey: string, label = "member") {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  await db.insert(user).values({
    id,
    name: `Test ${label}`,
    email: `${id}@example.test`,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(member).values({
    id: `member-${id}`,
    organizationId: workspaceId,
    userId: id,
    role: roleKey,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

export async function removeUsers(ids: readonly string[]) {
  const { inArray } = await import("drizzle-orm");
  if (ids.length > 0) await db.delete(user).where(inArray(user.id, [...ids]));
}
