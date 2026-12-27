import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, interviews, member, user } from "@harly/db";

import { decide } from "./decide";

/** Outbox kinds addressed to a member about a candidate. */
export const TEAM_EMAIL_KINDS: ReadonlySet<string> = new Set([
  "application.received.recruiter",
  "interview.interviewer",
]);

/**
 * Asked again when a queued team email is about to leave: the member may have
 * been removed, lost access to the candidate, or turned out to be the candidate.
 */
export async function mayStillEmailMember(
  row: { workspaceId: string; kind: string; payload: unknown },
  database: typeof db = db,
): Promise<boolean> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : null);
  const address = text("ownerEmail") ?? text("recipientEmail");
  // Delivery refuses a row without a recipient with its own message.
  if (!address) return true;

  const [recipient] = await database
    .select({ userId: member.userId })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, row.workspaceId),
        eq(member.status, "active"),
        sql`lower(${user.email}) = ${address.trim().toLowerCase()}`,
      ),
    )
    .limit(1);
  if (!recipient) return false;

  const interviewId = text("interviewId");
  const [interview] = interviewId
    ? await database
        .select({
          applicationId: interviews.applicationId,
          candidateId: interviews.candidateId,
          jobId: interviews.jobId,
        })
        .from(interviews)
        .where(and(eq(interviews.workspaceId, row.workspaceId), eq(interviews.id, interviewId)))
        .limit(1)
    : [];
  const subject = interview
    ? interview.applicationId
      ? { applicationId: interview.applicationId }
      : { candidateId: interview.candidateId, jobId: interview.jobId }
    : text("applicationId")
      ? { applicationId: text("applicationId")! }
      : null;
  // The record is gone: nothing left to protect beyond membership.
  if (!subject) return true;

  const { team } = await decide(
    {
      workspaceId: row.workspaceId,
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        // Named people: only access and identity decide, not their preferences.
        type: "feedback.due",
        ...subject,
        recipients: [recipient.userId],
        ...(interviewId ? { panel: [recipient.userId] } : {}),
      },
    },
    database,
  );
  return team.length > 0;
}
