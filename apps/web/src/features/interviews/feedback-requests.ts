import "server-only";

import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import {
  candidates,
  db,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  jobs,
  notifications,
  scorecards,
  user as authUsers,
} from "@harly/db";

import { withNotificationCopy } from "@/features/notifications/copy";
import { createLogger } from "@/lib/logger";

const log = createLogger("interview-feedback");

type Executor = Pick<typeof db, "select" | "insert" | "update">;

/** Feedback is due this long after the interview ends. */
export const FEEDBACK_DUE_AFTER_HOURS = 48;
/** A past interview is only chased after this grace period, so a late "mark as complete" can happen first. */
export const FEEDBACK_GRACE_MINUTES = 30;
/** An overdue request is nudged at most this often, and this many times. */
export const FEEDBACK_NUDGE_EVERY_HOURS = 24;
export const FEEDBACK_MAX_NUDGES = 3;

const HOUR_MS = 60 * 60 * 1000;

export function feedbackDueAt(interview: {
  scheduledAt: Date;
  durationMins: number;
}): Date {
  return new Date(
    interview.scheduledAt.getTime() +
      interview.durationMins * 60_000 +
      FEEDBACK_DUE_AFTER_HOURS * HOUR_MS,
  );
}

/** The people who owe feedback on an interview: the lead and the panelists, never observers. */
async function interviewersOf(
  executor: Executor,
  workspaceId: string,
  interview: { id: string; interviewerId: string | null },
): Promise<string[]> {
  const rows = await executor
    .select({ userId: interviewParticipants.userId, role: interviewParticipants.role })
    .from(interviewParticipants)
    .where(
      and(
        eq(interviewParticipants.workspaceId, workspaceId),
        eq(interviewParticipants.interviewId, interview.id),
      ),
    );
  const ids = new Set(rows.filter((row) => row.role !== "observer").map((row) => row.userId));
  if (interview.interviewerId) ids.add(interview.interviewerId);
  return [...ids];
}

/**
 * Create the feedback requests of one interview (idempotent). An interviewer
 * who already submitted a scorecard for it starts as `submitted`.
 */
export async function ensureFeedbackRequests(
  executor: Executor,
  input: {
    workspaceId: string;
    interview: {
      id: string;
      scheduledAt: Date;
      durationMins: number;
      interviewerId: string | null;
    };
  },
): Promise<number> {
  const userIds = await interviewersOf(executor, input.workspaceId, input.interview);
  if (userIds.length === 0) return 0;
  const existing = await executor
    .select({ userId: scorecards.authorId, id: scorecards.id })
    .from(scorecards)
    .where(
      and(
        eq(scorecards.workspaceId, input.workspaceId),
        eq(scorecards.interviewId, input.interview.id),
        inArray(scorecards.authorId, userIds),
      ),
    );
  const submitted = new Map(existing.map((row) => [row.userId, row.id]));
  const dueAt = feedbackDueAt(input.interview);
  const created = await executor
    .insert(interviewFeedbackRequests)
    .values(
      userIds.map((userId) => ({
        workspaceId: input.workspaceId,
        interviewId: input.interview.id,
        userId,
        dueAt,
        status: submitted.has(userId) ? ("submitted" as const) : ("pending" as const),
        scorecardId: submitted.get(userId) ?? null,
      })),
    )
    .onConflictDoNothing({
      target: [
        interviewFeedbackRequests.interviewId,
        interviewFeedbackRequests.userId,
      ],
    })
    .returning({ id: interviewFeedbackRequests.id });
  return created.length;
}

/** The interview was canceled or the candidate did not show: nobody owes feedback. */
export async function waiveFeedbackRequests(
  executor: Executor,
  input: { workspaceId: string; interviewId: string },
): Promise<void> {
  await executor
    .update(interviewFeedbackRequests)
    .set({ status: "waived", updatedAt: new Date() })
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.interviewId, input.interviewId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    );
}

/**
 * Create requests for interviews that have ended without any: completed ones,
 * and scheduled ones whose time passed (the coordinator still has to close
 * them, but the interviewers should not wait for that to write feedback).
 */
export async function createDueFeedbackRequests(
  now: Date = new Date(),
  limit = 200,
): Promise<number> {
  const graceMs = FEEDBACK_GRACE_MINUTES * 60_000;
  const rows = await db
    .select({
      id: interviews.id,
      workspaceId: interviews.workspaceId,
      scheduledAt: interviews.scheduledAt,
      durationMins: interviews.durationMins,
      interviewerId: interviews.interviewerId,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(eq(candidates.id, interviews.candidateId), isNull(candidates.deletedAt)),
    )
    .where(
      and(
        inArray(interviews.status, ["scheduled", "completed"]),
        sql`${interviews.scheduledAt} + (${interviews.durationMins} * interval '1 minute') + ${graceMs / 1000} * interval '1 second' <= ${now.toISOString()}`,
        notExists(
          db
            .select({ id: interviewFeedbackRequests.id })
            .from(interviewFeedbackRequests)
            .where(eq(interviewFeedbackRequests.interviewId, interviews.id)),
        ),
      ),
    )
    .orderBy(asc(interviews.scheduledAt))
    .limit(limit);

  let created = 0;
  for (const row of rows) {
    try {
      created += await ensureFeedbackRequests(db, {
        workspaceId: row.workspaceId,
        interview: row,
      });
    } catch (error) {
      log.error(error, "could not create feedback requests");
    }
  }
  return created;
}

export type OverdueFeedbackRequest = {
  id: string;
  workspaceId: string;
  interviewId: string;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  candidateId: string;
  applicationId: string;
  candidateName: string;
  jobTitle: string;
  interviewType: string;
  scheduledAt: Date;
  dueAt: Date;
  reminderCount: number;
};

/** Pending requests past their deadline that are due another nudge. */
export async function listOverdueFeedbackRequests(
  now: Date = new Date(),
  limit = 100,
): Promise<OverdueFeedbackRequest[]> {
  const nudgeBefore = new Date(now.getTime() - FEEDBACK_NUDGE_EVERY_HOURS * HOUR_MS);
  return db
    .select({
      id: interviewFeedbackRequests.id,
      workspaceId: interviewFeedbackRequests.workspaceId,
      interviewId: interviewFeedbackRequests.interviewId,
      userId: interviewFeedbackRequests.userId,
      userEmail: authUsers.email,
      userName: authUsers.name,
      candidateId: interviews.candidateId,
      applicationId: interviews.applicationId,
      candidateName: sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`,
      jobTitle: jobs.title,
      interviewType: interviews.type,
      scheduledAt: interviews.scheduledAt,
      dueAt: interviewFeedbackRequests.dueAt,
      reminderCount: interviewFeedbackRequests.reminderCount,
    })
    .from(interviewFeedbackRequests)
    .innerJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(
      candidates,
      and(eq(candidates.id, interviews.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
    .innerJoin(authUsers, eq(authUsers.id, interviewFeedbackRequests.userId))
    .where(
      and(
        eq(interviewFeedbackRequests.status, "pending"),
        lte(interviewFeedbackRequests.dueAt, now),
        sql`${interviewFeedbackRequests.reminderCount} < ${FEEDBACK_MAX_NUDGES}`,
        or(
          isNull(interviewFeedbackRequests.remindedAt),
          lte(interviewFeedbackRequests.remindedAt, nudgeBefore),
        ),
      ),
    )
    .orderBy(asc(interviewFeedbackRequests.dueAt))
    .limit(limit);
}

/** In-app nudge for one overdue request; marks it reminded. */
export async function nudgeOverdueFeedback(
  request: OverdueFeedbackRequest,
  now: Date = new Date(),
): Promise<void> {
  const claimed = await db
    .update(interviewFeedbackRequests)
    .set({
      remindedAt: now,
      reminderCount: sql`${interviewFeedbackRequests.reminderCount} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(interviewFeedbackRequests.id, request.id),
        eq(interviewFeedbackRequests.status, "pending"),
        eq(interviewFeedbackRequests.reminderCount, request.reminderCount),
      ),
    )
    .returning({ id: interviewFeedbackRequests.id });
  // Another worker nudged it first.
  if (claimed.length === 0) return;

  await db
    .insert(notifications)
    .values({
      workspaceId: request.workspaceId,
      userId: request.userId,
      type: "interview.feedback_due",
      title: `Feedback needed: ${request.candidateName}`,
      body: `Your feedback on the ${request.jobTitle} interview is overdue.`,
      href: `/dashboard/candidates/${request.candidateId}?application=${request.applicationId}`,
      metadata: withNotificationCopy(
        { interviewId: request.interviewId },
        {
          key: "interviewFeedbackDue",
          values: { candidateName: request.candidateName, job: request.jobTitle },
        },
      ),
      dedupeKey: `interview-feedback:${request.id}:${request.reminderCount + 1}`,
    })
    .onConflictDoNothing();
}

/** Pending feedback the person owes, oldest deadline first. Powers the review queue. */
export async function listPendingFeedbackFor(input: {
  workspaceId: string;
  userId: string;
}): Promise<
  Array<{
    requestId: string;
    interviewId: string;
    applicationId: string;
    candidateId: string;
    candidateName: string;
    jobTitle: string;
    interviewType: string;
    scheduledAt: Date;
    dueAt: Date;
  }>
> {
  return db
    .select({
      requestId: interviewFeedbackRequests.id,
      interviewId: interviews.id,
      applicationId: interviews.applicationId,
      candidateId: interviews.candidateId,
      candidateName: sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`,
      jobTitle: jobs.title,
      interviewType: interviews.type,
      scheduledAt: interviews.scheduledAt,
      dueAt: interviewFeedbackRequests.dueAt,
    })
    .from(interviewFeedbackRequests)
    .innerJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(
      candidates,
      and(eq(candidates.id, interviews.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.userId, input.userId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    )
    .orderBy(asc(interviewFeedbackRequests.dueAt));
}
