import "server-only";

import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviews,
  jobs,
  organization,
} from "@harly/db";

import { rejectionsHeldFromCandidate } from "@/features/portal/rejection-visibility";
import { getTranslations } from "@/i18n/server";
import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import {
  enqueueEmailOutbox,
  processEmailOutbox,
} from "@/lib/email/outbox-processor";
import { decide } from "@/features/comms/decide";
import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import { resolveInterviewZone } from "./email-queue";
import {
  createDueFeedbackRequests,
  listOverdueFeedbackRequests,
  nudgeOverdueFeedback,
} from "./feedback-requests";
import { loadInterviewPeople } from "./participants";
import { interviewModeTitle, interviewTypeTitle } from "./shared";

const log = createLogger("interview-reminders");

/** The reminder goes out when the interview is this close. */
export const REMINDER_LEAD_HOURS = 24;
/** An interview about to start is not reminded: the invite is fresh enough. */
export const REMINDER_MIN_LEAD_MINUTES = 30;

export type ReminderCounters = {
  reminded: number;
  feedbackRequests: number;
  nudged: number;
};

/**
 * Remind the candidate and the interviewers once, about 24 hours ahead. The
 * claim (`reminder_sent_at`) is taken before anything is queued, so overlapping
 * cron runs and a retried run cannot send twice; moving the interview clears
 * it so the new time is reminded again.
 */
export async function sendInterviewReminders(
  now: Date = new Date(),
  limit = 100,
  only?: { workspaceId: string },
): Promise<number> {
  const horizon = new Date(now.getTime() + REMINDER_LEAD_HOURS * 3_600_000);
  const earliest = new Date(now.getTime() + REMINDER_MIN_LEAD_MINUTES * 60_000);
  const found = await db
    .select({
      id: interviews.id,
      workspaceId: interviews.workspaceId,
      applicationId: interviews.applicationId,
      applicationStatus: applications.status,
    })
    .from(interviews)
    // A rejected, withdrawn or hired application has no interview to remind of,
    // except a rejection the candidate has not been told about (filtered below).
    .innerJoin(
      applications,
      and(
        eq(applications.id, interviews.applicationId),
        or(
          eq(applications.status, "active"),
          and(
            eq(applications.status, "rejected"),
            sql`exists (
              select 1 from "activity_events" e
              where e."workspace_id" = ${applications.workspaceId}
                and e."entity_id" = ${applications.id}
                and e."type" = 'application.rejected'
                and e."metadata"->>'candidateNoticeAt' is not null
            )`,
          ),
        ),
      ),
    )
    .innerJoin(
      candidates,
      and(eq(candidates.id, interviews.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
    .where(
      and(
        only ? eq(interviews.workspaceId, only.workspaceId) : undefined,
        eq(interviews.status, "scheduled"),
        isNull(interviews.reminderSentAt),
        gt(interviews.scheduledAt, earliest),
        lte(interviews.scheduledAt, horizon),
      ),
    )
    .orderBy(asc(interviews.scheduledAt))
    .limit(limit);

  // The candidate who has not heard of a rejection is reminded as usual.
  const held = new Set<string>();
  for (const [workspaceId, rows] of Map.groupBy(found, (row) => row.workspaceId)) {
    const rejected = rows.filter((row) => row.applicationStatus === "rejected");
    const ids = await rejectionsHeldFromCandidate(workspaceId, rejected.map((row) => row.applicationId));
    for (const id of ids) held.add(id);
  }
  const due = found.filter((row) => row.applicationStatus === "active" || held.has(row.applicationId));

  let reminded = 0;
  for (const { id, workspaceId } of due) {
    try {
      // `updated_at` is left alone: a reminder is not a change to the interview.
      const claimed = await db
        .update(interviews)
        .set({ reminderSentAt: now, updatedAt: sql`${interviews.updatedAt}` })
        .where(
          and(
            eq(interviews.id, id),
            eq(interviews.status, "scheduled"),
            isNull(interviews.reminderSentAt),
          ),
        )
        .returning();
      const interview = claimed[0];
      if (!interview) continue;
      await queueReminderEmails(workspaceId, interview);
      reminded += 1;
    } catch (error) {
      log.error(error, "interview reminder failed");
    }
  }
  return reminded;
}

async function queueReminderEmails(
  workspaceId: string,
  interview: typeof interviews.$inferSelect,
) {
  const [context] = await db
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      timezone: candidates.timezone,
      companyName: organization.name,
      jobTitle: jobs.title,
    })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, interview.jobId))
    .innerJoin(organization, eq(organization.id, workspaceId))
    .where(eq(candidates.id, interview.candidateId))
    .limit(1);
  if (!context) return;

  const people = await loadInterviewPeople({ workspaceId, interviewId: interview.id });
  const tl = await getTranslations("labels.interviews");
  // The candidate keeps the zone of their invitation.
  const timeZone = await resolveInterviewZone({
    workspaceId,
    kind: "interview.rescheduled",
    interviewId: interview.id,
    candidateTimeZone: context.timezone,
  });
  const location = interview.meetLink ?? interview.location ?? undefined;
  const scheduledAt = interview.scheduledAt.toISOString();
  const ids: string[] = [];

  ids.push(
    await enqueueEmailOutbox(
      workspaceId,
      "interview.reminder",
      {
        interviewId: interview.id,
        revision: interview.updatedAt.getTime(),
        candidateEmail: context.email,
        candidateName: `${context.firstName} ${context.lastName}`.trim(),
        companyName: context.companyName,
        jobTitle: context.jobTitle,
        interviewType: interviewTypeTitle(tl, interview.type),
        interviewTypeId: interview.type,
        modeId: interview.mode,
        mode: interviewModeTitle(tl, interview.mode),
        scheduledAt,
        timeZone,
        location,
        durationMins: interview.durationMins,
        candidateMessage: interview.candidateMessage ?? undefined,
        replyTo: await resolveCandidateReplyTo({ workspaceId, applicationId: interview.applicationId }),
      },
      `interview:${interview.id}:reminder:${scheduledAt}`,
    ),
  );
  const panel = people.map((p) => p.name).filter((n): n is string => Boolean(n));
  const { team } = await decide({
    workspaceId,
    actorUserId: null,
    surface: "system",
    event: {
      kind: "team",
      type: "interview.reminder",
      applicationId: interview.applicationId,
      recipients: people.map((p) => p.userId),
      panel: people.map((p) => p.userId),
    },
  });
  const modes = new Map(team.map((row) => [row.userId, row.email.mode]));
  for (const person of people) {
    const mode = modes.get(person.userId) ?? "off";
    if (!person.email || mode === "off") continue;
    const id = await enqueueTeamEmail({
        workspaceId,
        userId: person.userId,
        mode,
        kind: "interview.interviewer",
        about: {
          type: "interview.scheduled",
          applicationId: interview.applicationId,
          candidateId: interview.candidateId,
          jobId: interview.jobId,
          interviewAt: interview.scheduledAt,
        },
        payload: {
          recipientEmail: person.email,
          recipientName: person.name ?? undefined,
          recipientRole: person.role,
          action: "reminder",
          candidateName: `${context.firstName} ${context.lastName}`.trim(),
          companyName: context.companyName,
          jobTitle: context.jobTitle,
          interviewTypeId: interview.type,
          modeId: interview.mode,
          scheduledAt,
          timeZone,
          location,
          durationMins: interview.durationMins,
          notes: interview.notes ?? undefined,
          panel,
          interviewId: interview.id,
          revision: interview.updatedAt.getTime(),
          candidateUrl: `${getHarlyPublicOrigin()}/dashboard/candidates/${interview.candidateId}?application=${interview.applicationId}`,
        },
        dedupeKey: `interview:${interview.id}:reminder:${person.userId}:${scheduledAt}`,
      });
    if (id) ids.push(id);
  }
  await processEmailOutbox({ ids, workspaceId });
}

/**
 * Chase feedback: create requests for interviews that have ended, then nudge
 * whoever is overdue, in the app and by email, a few days apart and not forever.
 */
export async function chaseInterviewFeedback(
  now: Date = new Date(),
): Promise<{ feedbackRequests: number; nudged: number }> {
  const feedbackRequests = await createDueFeedbackRequests(now);
  const overdue = await listOverdueFeedbackRequests(now);
  let nudged = 0;
  for (const request of overdue) {
    try {
      await nudgeOverdueFeedback(request, now);
      // Feedback a teammate asked for from the profile is nudged in the app only;
      // the reminder email is written around an interview.
      const mode =
        request.userEmail && request.interviewId && request.interviewType && request.scheduledAt
          ? await feedbackEmailMode(request)
          : "off";
      if (mode !== "off" && request.userEmail && request.interviewId && request.interviewType && request.scheduledAt) {
        const tl = await getTranslations("labels.interviews");
        const outboxId = await enqueueTeamEmail({
          workspaceId: request.workspaceId,
          userId: request.userId,
          mode,
          kind: "interview.interviewer",
          about: {
            type: "interview.feedback_due",
            applicationId: request.applicationId,
            candidateId: request.candidateId,
          },
          payload: {
            recipientEmail: request.userEmail,
            recipientName: request.userName ?? undefined,
            action: "feedback_due",
            candidateName: request.candidateName,
            companyName: await companyName(request.workspaceId),
            jobTitle: request.jobTitle,
            interviewType: interviewTypeTitle(tl, request.interviewType),
            interviewTypeId: request.interviewType,
            scheduledAt: request.scheduledAt.toISOString(),
            interviewId: request.interviewId,
            candidateUrl: `${getHarlyPublicOrigin()}/dashboard/candidates/${request.candidateId}?application=${request.applicationId}`,
          },
          dedupeKey: `interview:${request.interviewId}:feedback-due:${request.userId}:${request.reminderCount + 1}`,
        });
        if (outboxId) {
          await processEmailOutbox({ ids: [outboxId], workspaceId: request.workspaceId });
        }
      }
      nudged += 1;
    } catch (error) {
      log.error(error, "feedback nudge failed");
    }
  }
  return { feedbackRequests, nudged };
}

async function companyName(workspaceId: string): Promise<string> {
  const [row] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row?.name ?? "";
}

async function feedbackEmailMode(request: {
  workspaceId: string;
  applicationId: string;
  userId: string;
}) {
  const { team } = await decide({
    workspaceId: request.workspaceId,
    actorUserId: null,
    surface: "system",
    event: {
      kind: "team",
      type: "feedback.due",
      applicationId: request.applicationId,
      recipients: [request.userId],
      panel: [request.userId],
    },
  });
  return team[0]?.email.mode ?? "off";
}
