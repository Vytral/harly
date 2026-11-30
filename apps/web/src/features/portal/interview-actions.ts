"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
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
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";

type Result = { ok: true } | { ok: false; error: string };

const idSchema = z.object({ interviewId: z.uuid() });
/** Within this long after a reschedule request, another one does not notify the team again. */
const RESCHEDULE_REQUEST_QUIET_MS = 10 * 60_000;

const requestSchema = idSchema.extend({
  note: z.string().trim().max(1000).optional(),
});

/**
 * The portal session's own upcoming interview, or null. A candidate can only
 * answer for an interview that is still scheduled and in the future.
 */
async function ownScheduledInterview(interviewId: string) {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return { session: null, interview: null } as const;
  const session = await resolvePortalSession(token);
  if (!session) return { session: null, interview: null } as const;
  const [interview] = await db
    .select()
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
        eq(interviews.id, interviewId),
        eq(interviews.workspaceId, session.workspaceId),
        eq(interviews.candidateId, session.candidateId),
        eq(interviews.status, "scheduled"),
      ),
    )
    .limit(1);
  if (!interview || interview.interviews.scheduledAt.getTime() <= Date.now()) {
    return { session, interview: null } as const;
  }
  return {
    session,
    interview: interview.interviews,
    candidate: interview.candidates,
  } as const;
}

/** The candidate confirms they will be there. */
export async function confirmInterviewAttendanceAction(input: {
  interviewId: string;
}): Promise<Result> {
  const t = await getTranslations("server.portal.interviewActions");
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalid") };
  const { session, interview } = await ownScheduledInterview(parsed.data.interviewId);
  if (!session) return { ok: false, error: t("sessionExpired") };
  if (!interview) return { ok: false, error: t("notAvailable") };

  await db
    .update(interviews)
    .set({ candidateConfirmedAt: new Date(), rescheduleRequestedAt: null, rescheduleRequestNote: null })
    .where(
      and(
        eq(interviews.id, interview.id),
        eq(interviews.workspaceId, session.workspaceId),
        eq(interviews.status, "scheduled"),
      ),
    );
  await db.insert(activityEvents).values({
    workspaceId: session.workspaceId,
    actorId: null,
    entityType: "application",
    entityId: interview.applicationId,
    type: "interview.confirmed",
    metadata: { interviewId: interview.id, via: "portal" },
  });
  revalidatePath(`/dashboard/candidates/${interview.candidateId}`);
  revalidatePath("/portal/dashboard");
  return { ok: true };
}

/**
 * The candidate cannot make it and asks for another time. Harly does not
 * move the interview on its own: the interviewers and the job's recruiters get
 * a notification and decide.
 */
export async function requestInterviewRescheduleAction(input: {
  interviewId: string;
  note?: string;
}): Promise<Result> {
  const t = await getTranslations("server.portal.interviewActions");
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalid") };
  const { session, interview, candidate } = await ownScheduledInterview(parsed.data.interviewId);
  if (!session) return { ok: false, error: t("sessionExpired") };
  if (!interview || !candidate) return { ok: false, error: t("notAvailable") };

  const now = new Date();
  // A repeat request inside the quiet window keeps the latest note but tells
  // nobody again, so a candidate cannot flood the hiring team with notifications.
  const alreadyAsked =
    interview.rescheduleRequestedAt !== null &&
    now.getTime() - interview.rescheduleRequestedAt.getTime() < RESCHEDULE_REQUEST_QUIET_MS;
  await db
    .update(interviews)
    .set({
      ...(alreadyAsked ? {} : { rescheduleRequestedAt: now }),
      rescheduleRequestNote: parsed.data.note || null,
      candidateConfirmedAt: null,
    })
    .where(
      and(
        eq(interviews.id, interview.id),
        eq(interviews.workspaceId, session.workspaceId),
        eq(interviews.status, "scheduled"),
      ),
    );
  if (alreadyAsked) {
    revalidatePath("/portal/dashboard");
    return { ok: true };
  }

  const people = await loadInterviewPeople({
    workspaceId: session.workspaceId,
    interviewId: interview.id,
  });
  const team = await db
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
  const candidateName = `${candidate.firstName} ${candidate.lastName}`.trim();
  if (recipients.length > 0) {
    await db
      .insert(notifications)
      .values(
        recipients.map((userId) => ({
          workspaceId: session.workspaceId,
          userId,
          actorId: null,
          type: "interview.reschedule_requested",
          title: `${candidateName} asked to reschedule`,
          body: parsed.data.note || null,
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
  await db.insert(activityEvents).values({
    workspaceId: session.workspaceId,
    actorId: null,
    entityType: "application",
    entityId: interview.applicationId,
    type: "interview.reschedule_requested",
    metadata: { interviewId: interview.id, via: "portal", note: parsed.data.note || null },
  });
  revalidatePath(`/dashboard/candidates/${interview.candidateId}`);
  revalidatePath("/portal/dashboard");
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
