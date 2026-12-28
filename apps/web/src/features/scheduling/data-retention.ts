import "server-only";

import { and, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";

import { db, interviewInvitations, rateLimitBuckets } from "@harly/db";

import { pruneBusyCache } from "@/lib/calendar/feeds";

/**
 * What scheduling keeps only for a while. Run by the interview reminders job;
 * safe to run twice at once, and again.
 */

const DAY_MS = 86_400_000;
/** What a candidate wrote on a link that lapsed or was withdrawn. */
export const CLOSED_INVITATION_TEXT_DAYS = 90;
/** Attempt counters of an interview, after the interview. */
export const ATTEMPT_KEEP_DAYS = 7;

export async function pruneSchedulingData(
  now = new Date(),
  only?: { workspaceId: string },
): Promise<{ invitationsCleared: number; countersRemoved: number }> {
  // Busy times read from calendars are not kept longer than a day.
  await pruneBusyCache(now);

  const cleared = await db
    .update(interviewInvitations)
    .set({ candidateNote: null, candidateTimeZone: null, noteAt: null, updatedAt: sql`${interviewInvitations.updatedAt}` })
    .where(
      and(
        only ? eq(interviewInvitations.workspaceId, only.workspaceId) : undefined,
        inArray(interviewInvitations.status, ["expired", "revoked"]),
        lt(interviewInvitations.updatedAt, new Date(now.getTime() - CLOSED_INVITATION_TEXT_DAYS * DAY_MS)),
        or(isNotNull(interviewInvitations.candidateNote), isNotNull(interviewInvitations.candidateTimeZone)),
      ),
    )
    .returning({ id: interviewInvitations.id });

  // The keys of these counters hold record ids and a time, never a person.
  const interviewPassed = Math.floor((now.getTime() - ATTEMPT_KEEP_DAYS * DAY_MS) / 1000);
  const lapsed = new Date(now.getTime() - DAY_MS).toISOString();
  const counters = await db
    .delete(rateLimitBuckets)
    .where(
      sql`(
        ((${rateLimitBuckets.key} like 'interview-effects:%' or ${rateLimitBuckets.key} like 'interviewer-gone:%')
          and split_part(${rateLimitBuckets.key}, ':', 3) ~ '^[0-9]+$'
          and split_part(${rateLimitBuckets.key}, ':', 3)::bigint < ${interviewPassed})
        or ((${rateLimitBuckets.key} like 'calendar-backoff:%' or ${rateLimitBuckets.key} like 'calendar-feed:%'
          or ${rateLimitBuckets.key} like 'portal:schedule-%')
          and ${rateLimitBuckets.resetAt} < ${lapsed}::timestamptz)
      )`,
    )
    .returning({ key: rateLimitBuckets.key });
  return { invitationsCleared: cleared.length, countersRemoved: counters.length };
}
