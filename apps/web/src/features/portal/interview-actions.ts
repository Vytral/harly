"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  activityEvents,
  candidates,
  db,
  interviews,
  jobHiringTeam,
  notifications,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { loadInterviewPeople } from "@/features/interviews/participants";
import { isValidTimeZone } from "@/lib/email/interview-time";
import { withNotificationCopy } from "@/features/notifications/copy";
import { PORTAL_SESSION_COOKIE, resolvePortalSession, type PortalSession } from "@/lib/portal-auth";

type Result =
  | { ok: true }
  /** `stale`: the interview changed since the page loaded, so the page must refresh. */
  | { ok: false; error: string; stale?: true };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const seenSchema = z.object({
  interviewId: z.uuid(),
  /** The start time on the candidate's screen: an answer is only for that time. */
  scheduledAt: z.iso.datetime(),
});
/** Within this long after a reschedule request, another one does not notify the team again. */
const RESCHEDULE_REQUEST_QUIET_MS = 10 * 60_000;

const requestSchema = seenSchema.extend({
  note: z.string().trim().max(1000).optional(),
});

async function portalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  return token ? resolvePortalSession(token) : null;
}

/**
 * Lock the interview the candidate is answering, or null when it is no longer
 * the one they saw: still scheduled, at the same time. A
 * concurrent cancellation or move is waited for and then seen, so the answer and
 * everything written with it in this transaction are about the real interview.
 */
async function lockSeenInterview(
  tx: Tx,
  session: PortalSession,
  seen: z.infer<typeof seenSchema>,
) {
  const [row] = await tx
    .select({
      interview: interviews,
      candidateName: sql<string>`trim(concat_ws(' ', ${candidates.firstName}, ${candidates.lastName}))`,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, interviews.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(interviews.id, seen.interviewId),
        eq(interviews.workspaceId, session.workspaceId),
        eq(interviews.candidateId, session.candidateId),
        eq(interviews.status, "scheduled"),
        // The page has millisecond dates; the column can hold microseconds.
        sql`date_trunc('milliseconds', ${interviews.scheduledAt}) = ${seen.scheduledAt}::timestamptz`,
      ),
    )
    .for("update", { of: interviews })
    .limit(1);
  return row ?? null;
}

function revalidateInterview(interview: { candidateId: string; applicationId: string }) {
  revalidatePath(`/dashboard/candidates/${interview.candidateId}`);
  revalidatePath("/portal/dashboard");
  revalidatePath(`/portal/applications/${interview.applicationId}`);
}

/** The candidate confirms they will be there. */
export async function confirmInterviewAttendanceAction(
  input: z.input<typeof seenSchema>,
): Promise<Result> {
  const t = await getTranslations("server.portal.interviewActions");
  const parsed = seenSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalid") };
  const session = await portalSession();
  if (!session) return { ok: false, error: t("sessionExpired") };
  if (new Date(parsed.data.scheduledAt) <= new Date()) {
    return { ok: false, error: t("notAvailable"), stale: true };
  }

  const confirmed = await db.transaction(async (tx) => {
    const seen = await lockSeenInterview(tx, session, parsed.data);
    if (!seen) return null;
    const { interview } = seen;
    if (interview.candidateConfirmedAt && !interview.rescheduleRequestedAt) return interview;
    await tx
      .update(interviews)
      .set({ candidateConfirmedAt: new Date(), rescheduleRequestedAt: null, rescheduleRequestNote: null })
      .where(eq(interviews.id, interview.id));
    await tx.insert(activityEvents).values({
      workspaceId: session.workspaceId,
      actorId: null,
      entityType: "application",
      entityId: interview.applicationId,
      type: "interview.confirmed",
      metadata: { interviewId: interview.id, via: "portal" },
    });
    return interview;
  });
  if (!confirmed) return { ok: false, error: t("changed"), stale: true };
  revalidateInterview(confirmed);
  return { ok: true };
}

/**
 * The candidate cannot make it and asks for another time. Harly does not
 * move the interview on its own: the interviewers and the job's recruiters get
 * a notification and decide.
 */
export async function requestInterviewRescheduleAction(
  input: z.input<typeof requestSchema>,
): Promise<Result> {
  const t = await getTranslations("server.portal.interviewActions");
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalid") };
  const session = await portalSession();
  if (!session) return { ok: false, error: t("sessionExpired") };
  if (new Date(parsed.data.scheduledAt) <= new Date()) {
    return { ok: false, error: t("notAvailable"), stale: true };
  }
  const note = parsed.data.note || null;

  const requested = await db.transaction(async (tx) => {
    const seen = await lockSeenInterview(tx, session, parsed.data);
    if (!seen) return null;
    const { interview, candidateName } = seen;

    const now = new Date();
    // A repeat request inside the quiet window keeps the latest note but tells
    // nobody again, so a candidate cannot flood the hiring team with notifications.
    const alreadyAsked =
      interview.rescheduleRequestedAt !== null &&
      now.getTime() - interview.rescheduleRequestedAt.getTime() < RESCHEDULE_REQUEST_QUIET_MS;
    await tx
      .update(interviews)
      .set({
        ...(alreadyAsked ? {} : { rescheduleRequestedAt: now }),
        rescheduleRequestNote: note,
        candidateConfirmedAt: null,
      })
      .where(eq(interviews.id, interview.id));
    if (alreadyAsked) return interview;

    const people = await loadInterviewPeople({
      workspaceId: session.workspaceId,
      interviewId: interview.id,
      database: tx,
    });
    const team = await tx
      .select({ userId: jobHiringTeam.userId })
      .from(jobHiringTeam)
      .where(
        and(
          eq(jobHiringTeam.workspaceId, session.workspaceId),
          eq(jobHiringTeam.jobId, interview.jobId),
          inArray(jobHiringTeam.role, ["recruiter", "hiring_manager"]),
        ),
      );
    const recipients = [...new Set([...people.map((p) => p.userId), ...team.map((m) => m.userId)])];
    if (recipients.length > 0) {
      await tx
        .insert(notifications)
        .values(
          recipients.map((userId) => ({
            workspaceId: session.workspaceId,
            userId,
            actorId: null,
            type: "interview.reschedule_requested",
            title: `${candidateName} asked to reschedule`,
            body: note,
            href: `/dashboard/candidates/${interview.candidateId}?application=${interview.applicationId}`,
            metadata: withNotificationCopy(
              { interviewId: interview.id },
              {
                key: "interviewRescheduleRequested",
                values: { candidateName, job: interview.title ?? "" },
              },
            ),
            dedupeKey: `interview-reschedule-request:${interview.id}:${now.getTime()}`,
          })),
        )
        .onConflictDoNothing();
    }
    await tx.insert(activityEvents).values({
      workspaceId: session.workspaceId,
      actorId: null,
      entityType: "application",
      entityId: interview.applicationId,
      type: "interview.reschedule_requested",
      metadata: { interviewId: interview.id, via: "portal", note },
    });
    return interview;
  });
  if (!requested) return { ok: false, error: t("changed"), stale: true };
  revalidateInterview(requested);
  return { ok: true };
}

/**
 * Remember the candidate's own time zone, read from their browser while they
 * view their interviews. Invitations, reminders and the portal then show times
 * in it. Quiet by design: it never fails a page.
 */
export async function syncCandidateTimeZoneAction(input: {
  timeZone: string;
}): Promise<void> {
  if (!isValidTimeZone(input.timeZone)) return;
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return;
  const session = await resolvePortalSession(token);
  if (!session) return;
  await db
    .update(candidates)
    .set({ timezone: input.timeZone })
    .where(
      and(
        eq(candidates.id, session.candidateId),
        eq(candidates.workspaceId, session.workspaceId),
        or(isNull(candidates.timezone), ne(candidates.timezone, input.timeZone)),
      ),
    );
}
