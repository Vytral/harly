import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { member, type db, type StageTeamNotice } from "@harly/db";

/**
 * A rule names members only. Those already in it are not checked again, so one
 * who has since left does not block other changes to the stage.
 */
export async function assertTeamNoticeMembers(
  database: Pick<typeof db, "select">,
  workspaceId: string,
  next: StageTeamNotice | null,
  stored: StageTeamNotice | null,
): Promise<void> {
  const known = new Set(stored?.userIds ?? []);
  const added = [...new Set(next?.userIds ?? [])].filter((id) => !known.has(id));
  if (added.length === 0) return;
  const rows = await database
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, added),
      ),
    );
  if (rows.length !== added.length) {
    throw ApiError.unprocessable("Only active members of this workspace can be named.", {
      code: "unknown_member",
    });
  }
}
