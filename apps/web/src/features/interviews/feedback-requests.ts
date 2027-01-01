import "server-only";

import type { CommsDatabase } from "@/features/comms/decide";
import { announceAllFeedback, applicationOfInterview } from "@/features/comms/milestones";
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
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  jobs,
  scorecards,
  user as authUsers,
} from "@harly/db";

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
  // Everybody had already answered before anything asked them.
  if (created.length > 0 && userIds.every((userId) => submitted.has(userId))) {
    // The caller's transaction, when there is one.
    const database = executor as CommsDatabase;
    const applicationId = await applicationOfInterview(input.workspaceId, input.interview.id, database);
    if (applicationId) {
      await announceAllFeedback(
        { workspaceId: input.workspaceId, applicationId, interviewId: input.interview.id, actorUserId: null },
        database,
      );
    }
  }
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
  /** Null for feedback a teammate requested from the candidate profile. */
  interviewId: string | null;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  candidateId: string;
  applicationId: string;
  candidateName: string;
  jobTitle: string;
  interviewType: string | null;
  scheduledAt: Date | null;
  dueAt: Date;
  reminderCount: number;
};

/**
 * A request is only open while its application is: a hire, rejection (told or
 * held) or withdrawal closes it, and undoing that decision opens it again.
 */
export function applicationStillOpenSql() {
  return sql`exists (
    select 1 from ${applications}
    inner join ${candidates} on ${candidates.id} = ${applications.candidateId}
    where ${applications.id} = coalesce(
      ${interviewFeedbackRequests.applicationId},
      (select ${interviews.applicationId} from ${interviews} where ${interviews.id} = ${interviewFeedbackRequests.interviewId})
    )
    and ${applications.status} = 'active'
    and ${candidates.deletedAt} is null and ${candidates.anonymizedAt} is null
  )`;
}

/** Whether a reminder may be sent now, whoever sends it. */
export function remindableSql(now: Date) {
  return and(
    eq(interviewFeedbackRequests.status, "pending"),
    sql`${interviewFeedbackRequests.reminderCount} < ${FEEDBACK_MAX_NUDGES}`,
    or(
      isNull(interviewFeedbackRequests.remindedAt),
      lte(
        interviewFeedbackRequests.remindedAt,
        new Date(now.getTime() - FEEDBACK_NUDGE_EVERY_HOURS * HOUR_MS),
      ),
    ),
    applicationStillOpenSql(),
  );
}

/** What a reminder says, for the requests a query then narrows. */
export function selectFeedbackReminderTargets() {
  return db
    .select({
      id: interviewFeedbackRequests.id,
      workspaceId: interviewFeedbackRequests.workspaceId,
      interviewId: interviewFeedbackRequests.interviewId,
      userId: interviewFeedbackRequests.userId,
      userEmail: authUsers.email,
      userName: authUsers.name,
      candidateId: applications.candidateId,
      applicationId: applications.id,
      candidateName: sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`,
      jobTitle: jobs.title,
      interviewType: interviews.type,
      scheduledAt: interviews.scheduledAt,
      dueAt: interviewFeedbackRequests.dueAt,
      reminderCount: interviewFeedbackRequests.reminderCount,
    })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(
      applications,
      eq(
        applications.id,
        sql`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`,
      ),
    )
    .innerJoin(
      candidates,
      and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .innerJoin(authUsers, eq(authUsers.id, interviewFeedbackRequests.userId))
    .$dynamic();
}

/** Pending requests past their deadline that are due another nudge. */
export async function listOverdueFeedbackRequests(
  now: Date = new Date(),
  limit = 100,
): Promise<OverdueFeedbackRequest[]> {
  return selectFeedbackReminderTargets()
    .where(and(remindableSql(now), lte(interviewFeedbackRequests.dueAt, now)))
    .orderBy(asc(interviewFeedbackRequests.dueAt))
    .limit(limit);
}
