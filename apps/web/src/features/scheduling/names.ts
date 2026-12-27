import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, interviewInvitations, interviews, user } from "@harly/db";

/**
 * A self-booked interview whose rules hide interviewer names must not name them
 * to the candidate anywhere: emails, portal or a calendar guest list.
 */

export async function interviewerNamesHidden(input: {
  workspaceId: string;
  interviewId: string;
  database?: Pick<typeof db, "select">;
}): Promise<boolean> {
  const [row] = await (input.database ?? db)
    .select({ id: interviewInvitations.id })
    .from(interviewInvitations)
    .where(
      and(
        eq(interviewInvitations.workspaceId, input.workspaceId),
        eq(interviewInvitations.interviewId, input.interviewId),
        sql`${interviewInvitations.rules}->>'showInterviewerNames' = 'false'`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

const hidden = sql`exists (select 1 from ${interviewInvitations} where ${interviewInvitations.workspaceId} = ${interviews.workspaceId} and ${interviewInvitations.interviewId} = ${interviews.id} and ${interviewInvitations.rules}->>'showInterviewerNames' = 'false')`;

/** `interviews` joined to `user`: the name and photo, or null when hidden. */
export const visibleInterviewerName = sql<string | null>`case when ${hidden} then null else ${user.name} end`;
export const visibleInterviewerImage = sql<string | null>`case when ${hidden} then null else ${user.image} end`;
