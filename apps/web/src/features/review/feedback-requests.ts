import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  jobs,
  user,
} from "@harly/db";
import { notify } from "@/features/comms/notify";

import {
  feedbackRequestBlock,
  type ApplicationStatus,
} from "@/features/applications/next-steps";
import { FEEDBACK_DUE_AFTER_HOURS } from "@/features/interviews/feedback-requests";
import {
  jobsAccessibleToMember,
  listMembersWithJobAccess,
  loadJobAccessTargets,
  type EligibleMember,
} from "@/features/jobs/member-access";
import { logAuditEvent } from "@/lib/audit-log";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";
import { runOfEffect } from "@/server/events/run-of";

/**
 * "Request feedback": a teammate asks colleagues for their feedback on an
 * application from the candidate profile. It reuses the feedback request model
 * of interviews (`interview_feedback_requests`) with no interview: the request
 * names the application, lands in the reviewer's queue ("feedback you owe"),
 * is nudged by the same reminder cron, and is fulfilled by any scorecard the
 * reviewer submits on that application.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = Pick<Tx, "select" | "update">;

export const MAX_FEEDBACK_REVIEWERS = 10;
export const MAX_FEEDBACK_NOTE_LENGTH = 1000;
const HOUR_MS = 3_600_000;

export type RequestFeedbackInput = {
  workspaceId: string;
  /** Needs `collab:write` on the application's job. */
  actorUserId: string;
  applicationId: string;
  reviewerIds: readonly string[];
  note?: string | null;
  /** Defaults to 48 hours from now, like interview feedback. */
  dueAt?: Date | null;
};

type ApplicationTarget = {
  id: string;
  candidateId: string;
  jobId: string;
  status: ApplicationStatus;
  jobTitle: string;
  candidateName: string;
};

export const FEEDBACK_REQUEST_CLOSED_MESSAGE =
  "Feedback can only be requested while the application is active.";

async function loadApplicationTarget(
  workspaceId: string,
  applicationId: string,
): Promise<{ application: ApplicationTarget; job: { id: string; department: string | null; region: string | null } }> {
  const [row] = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      status: applications.status,
      jobTitle: jobs.title,
      first: candidates.firstName,
      last: candidates.lastName,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)),
    )
    .limit(1);
  if (!row) throw ApiError.notFound("Application not found.");
  const [job] = await loadJobAccessTargets(workspaceId, [row.jobId]);
  if (!job) throw ApiError.notFound("Application not found.");
  return {
    application: {
      id: row.id,
      candidateId: row.candidateId,
      jobId: row.jobId,
      status: row.status,
      jobTitle: row.jobTitle,
      candidateName: `${row.first} ${row.last}`,
    },
    job,
  };
}

/**
 * One open request per person and application: asking again refreshes it. The
 * last reminder time stays, so asking again does not allow a second one today.
 */
export async function upsertFeedbackRequest(
  tx: Tx,
  input: {
    workspaceId: string;
    applicationId: string;
    userId: string;
    requestedById: string;
    note: string | null;
    dueAt: Date;
    now: Date;
  },
): Promise<string> {
  const { now, ...values } = input;
  const [row] = await tx
    .insert(interviewFeedbackRequests)
    .values(values)
    .onConflictDoUpdate({
      target: [interviewFeedbackRequests.applicationId, interviewFeedbackRequests.userId],
      targetWhere: sql`${interviewFeedbackRequests.interviewId} is null and ${interviewFeedbackRequests.status} = 'pending'`,
      set: {
        dueAt: input.dueAt,
        note: input.note,
        requestedById: input.requestedById,
        reminderCount: 0,
        updatedAt: now,
      },
    })
    .returning({ id: interviewFeedbackRequests.id });
  return row!.id;
}

/** Who can be asked: active members who may give feedback and can see the job. */
export async function listFeedbackReviewerOptions(input: {
  workspaceId: string;
  actorUserId: string;
  applicationId: string;
}): Promise<EligibleMember[]> {
  const { job } = await loadApplicationTarget(input.workspaceId, input.applicationId);
  const actorJobs = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "collab:write",
    targets: [job],
  });
  if (!actorJobs.has(job.id)) throw ApiError.notFound("Application not found.");
  const members = await listMembersWithJobAccess({
    workspaceId: input.workspaceId,
    job,
    permission: "interviews:feedback",
  });
  return members.filter((entry) => entry.userId !== input.actorUserId);
}

export async function requestApplicationFeedback(
  input: RequestFeedbackInput,
): Promise<{ requested: number }> {
  const reviewerIds = [...new Set(input.reviewerIds)];
  if (reviewerIds.length === 0) {
    throw ApiError.unprocessable("Choose at least one teammate.");
  }
  if (reviewerIds.length > MAX_FEEDBACK_REVIEWERS) {
    throw ApiError.unprocessable(
      `Ask at most ${MAX_FEEDBACK_REVIEWERS} people at a time.`,
    );
  }
  if (reviewerIds.includes(input.actorUserId)) {
    throw ApiError.unprocessable("You cannot request feedback from yourself.");
  }
  const note = input.note?.trim() || null;
  if (note && note.length > MAX_FEEDBACK_NOTE_LENGTH) {
    throw ApiError.unprocessable("The note is too long.");
  }
  const now = new Date();
  const dueAt =
    input.dueAt ?? new Date(now.getTime() + FEEDBACK_DUE_AFTER_HOURS * HOUR_MS);
  if (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= now.getTime()) {
    throw ApiError.unprocessable("The due date must be in the future.");
  }

  const { application, job } = await loadApplicationTarget(
    input.workspaceId,
    input.applicationId,
  );
  // Same answer for an unknown application and one the actor cannot reach.
  const actorJobs = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "collab:write",
    targets: [job],
  });
  if (!actorJobs.has(job.id)) throw ApiError.notFound("Application not found.");
  // Asking for feedback is part of an open process, never of a closed one.
  if (feedbackRequestBlock(application.status)) {
    throw new ApiError("conflict", FEEDBACK_REQUEST_CLOSED_MESSAGE, {
      code: "application_closed",
    });
  }

  const eligible = new Set(
    (
      await listMembersWithJobAccess({
        workspaceId: input.workspaceId,
        job,
        permission: "interviews:feedback",
      })
    ).map((entry) => entry.userId),
  );
  if (reviewerIds.some((id) => !eligible.has(id))) {
    throw ApiError.unprocessable(
      "Everyone you ask needs access to this job and permission to give feedback.",
    );
  }

  const names = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, [...reviewerIds, input.actorUserId]));
  const nameOf = new Map(names.map((row) => [row.id, row.name]));
  const actorName = nameOf.get(input.actorUserId) ?? "A teammate";

  const events: PersistedDomainEvent[] = [];
  await db.transaction(async (tx) => {
    for (const reviewerId of reviewerIds) {
      const requestId = await upsertFeedbackRequest(tx, {
        workspaceId: input.workspaceId,
        applicationId: application.id,
        userId: reviewerId,
        requestedById: input.actorUserId,
        note,
        dueAt,
        now,
      });

      await notify(
        {
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          surface: "dashboard",
          event: {
            kind: "team",
            type: "feedback.due",
            applicationId: application.id,
            recipients: [reviewerId],
          },
          notificationType: "feedback.requested",
          title: `${actorName} asked for your feedback on ${application.candidateName}`,
          body: note ?? application.jobTitle,
          href: `/dashboard/candidates/${application.candidateId}?application=${application.id}`,
          metadata: { applicationId: application.id, requestId },
          copy: {
            key: "feedbackRequested",
            values: {
              actor: actorName,
              candidateName: application.candidateName,
              job: application.jobTitle,
            },
          },
          dedupeKey: `feedback-request:${requestId}:${now.getTime()}`,
        },
        tx,
      );
    }

    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "feedback.requested",
      metadata: {
        applicationId: application.id,
        jobId: application.jobId,
        reviewerIds,
        reviewerNames: reviewerIds.map((id) => nameOf.get(id) ?? ""),
        dueAt: dueAt.toISOString(),
      },
    });
    events.push(
      await persistDomainEvent(tx, {
        name: "feedback.requested",
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        aggregateType: "application",
        aggregateId: application.id,
        payload: {
          application: { id: application.id },
          candidate: { id: application.candidateId },
          reviewerIds,
          dueAt: dueAt.toISOString(),
        },
      }),
    );
  });
  await publishPersistedDomainEvents(events);

  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "application.feedback_requested",
    resourceType: "application",
    resourceId: application.id,
    metadata: { reviewerIds, dueAt: dueAt.toISOString() },
  });

  return { requested: reviewerIds.length };
}

/**
 * The requests of an automation step. Unlike a person asking again, it never
 * touches an open request, and asks each reviewer once per `effectKey`, however
 * often the step is repeated. The caller has checked that the workflow's creator
 * may ask; reviewers without access to the job are left out here.
 */
export async function requestAutomationFeedback(input: {
  workspaceId: string;
  actorUserId: string;
  applicationId: string;
  reviewerIds: readonly string[];
  dueAt: Date;
  note: string | null;
  /** Reviewers who get the request without the note. */
  noteHiddenFrom?: ReadonlySet<string>;
  effectKey: string;
}): Promise<{ requested: string[]; alreadyOpen: string[]; noAccess: string[] }> {
  const { application, job } = await loadApplicationTarget(input.workspaceId, input.applicationId);
  const eligible = new Set(
    (
      await listMembersWithJobAccess({
        workspaceId: input.workspaceId,
        job,
        permission: "interviews:feedback",
      })
    ).map((entry) => entry.userId),
  );
  const wanted = [...new Set(input.reviewerIds)].sort();
  const noAccess = wanted.filter((id) => !eligible.has(id));
  const requested: string[] = [];
  const alreadyOpen: string[] = [];

  const events: PersistedDomainEvent[] = [];
  await db.transaction(async (tx) => {
    // One automation at a time per application: the checks below then hold.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`feedback-request:${application.id}`}, 0))`,
    );
    const [done] = await tx
      .select({ metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, input.workspaceId),
          eq(activityEvents.entityId, application.id),
          eq(activityEvents.type, "feedback.requested"),
          sql`${activityEvents.metadata}->>'effectKey' = ${input.effectKey}`,
        ),
      )
      .limit(1);
    if (done) {
      requested.push(...((done.metadata as { reviewerIds?: string[] }).reviewerIds ?? []));
      return;
    }
    const open = new Set(
      (
        (await tx.execute(sql`
          select f.user_id as "userId" from interview_feedback_requests f
          left join interviews i on i.id = f.interview_id
          where f.workspace_id = ${input.workspaceId}
            and f.status = 'pending'
            and coalesce(f.application_id, i.application_id) = ${application.id}
        `)) as unknown as { userId: string }[]
      ).map((row) => row.userId),
    );
    for (const reviewerId of wanted) {
      if (!eligible.has(reviewerId)) continue;
      if (open.has(reviewerId)) {
        alreadyOpen.push(reviewerId);
        continue;
      }
      const note = input.noteHiddenFrom?.has(reviewerId) ? null : input.note;
      // A person may have asked in the same instant; theirs stands.
      const [row] = await tx
        .insert(interviewFeedbackRequests)
        .values({
          workspaceId: input.workspaceId,
          applicationId: application.id,
          userId: reviewerId,
          requestedById: input.actorUserId,
          note,
          dueAt: input.dueAt,
        })
        .onConflictDoNothing()
        .returning({ id: interviewFeedbackRequests.id });
      if (!row) {
        alreadyOpen.push(reviewerId);
        continue;
      }
      requested.push(reviewerId);
      await notify(
        {
          workspaceId: input.workspaceId,
          // Nobody is asking in person, so the workflow's creator can be asked.
          actorUserId: null,
          actorId: input.actorUserId,
          surface: "automation",
          event: {
            kind: "team",
            type: "feedback.due",
            applicationId: application.id,
            recipients: [reviewerId],
          },
          notificationType: "feedback.requested",
          title: `Your feedback is requested on ${application.candidateName}`,
          body: note ?? application.jobTitle,
          href: `/dashboard/candidates/${application.candidateId}?application=${application.id}`,
          metadata: { applicationId: application.id, requestId: row.id },
          copy: {
            key: "feedbackRequestedByAutomation",
            values: { candidateName: application.candidateName, job: application.jobTitle },
          },
          dedupeKey: `feedback-request:${row.id}`,
        },
        tx,
      );
    }
    if (requested.length === 0) return;
    const names = await tx
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, requested));
    const nameOf = new Map(names.map((row) => [row.id, row.name]));
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "feedback.requested",
      metadata: {
        applicationId: application.id,
        jobId: application.jobId,
        reviewerIds: requested,
        reviewerNames: requested.map((id) => nameOf.get(id) ?? ""),
        dueAt: input.dueAt.toISOString(),
        effectKey: input.effectKey,
      },
    });
    events.push(
      await persistDomainEvent(tx, {
        name: "feedback.requested",
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        aggregateType: "application",
        aggregateId: application.id,
        automationParentRunId: await runOfEffect(input.workspaceId, input.effectKey, tx),
        payload: {
          application: { id: application.id },
          candidate: { id: application.candidateId },
          reviewerIds: requested,
          dueAt: input.dueAt.toISOString(),
        },
      }),
    );
  });
  await publishPersistedDomainEvents(events);

  if (requested.length > 0) {
    await logAuditEvent({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId,
      action: "application.feedback_requested",
      resourceType: "application",
      resourceId: application.id,
      metadata: { reviewerIds: requested, dueAt: input.dueAt.toISOString() },
    });
  }
  return { requested, alreadyOpen, noAccess };
}

export type PendingFeedbackRequest = {
  id: string;
  userId: string;
  name: string;
  dueAt: string;
  requestedByName: string | null;
  note: string | null;
};

/** Open requests on an application, for the profile. */
export async function listPendingFeedbackRequests(input: {
  workspaceId: string;
  actorUserId: string;
  applicationId: string;
}): Promise<PendingFeedbackRequest[]> {
  const { job } = await loadApplicationTarget(input.workspaceId, input.applicationId);
  const actorJobs = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "candidates:view",
    targets: [job],
  });
  if (!actorJobs.has(job.id)) throw ApiError.notFound("Application not found.");
  const requester = db
    .select({ id: user.id, name: user.name })
    .from(user)
    .as("requester");
  const rows = await db
    .select({
      id: interviewFeedbackRequests.id,
      userId: interviewFeedbackRequests.userId,
      name: user.name,
      dueAt: interviewFeedbackRequests.dueAt,
      note: interviewFeedbackRequests.note,
      requestedByName: requester.name,
    })
    .from(interviewFeedbackRequests)
    .innerJoin(user, eq(user.id, interviewFeedbackRequests.userId))
    .leftJoin(requester, eq(requester.id, interviewFeedbackRequests.requestedById))
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.applicationId, input.applicationId),
        isNull(interviewFeedbackRequests.interviewId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    )
    .orderBy(interviewFeedbackRequests.dueAt);
  return rows.map((row) => ({ ...row, dueAt: row.dueAt.toISOString() }));
}

/** Withdraw an open request. Whoever may request feedback on the application may cancel it. */
export async function cancelFeedbackRequest(input: {
  workspaceId: string;
  actorUserId: string;
  requestId: string;
}): Promise<void> {
  const [request] = await db
    .select({
      id: interviewFeedbackRequests.id,
      applicationId: interviewFeedbackRequests.applicationId,
    })
    .from(interviewFeedbackRequests)
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.id, input.requestId),
        isNull(interviewFeedbackRequests.interviewId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (!request?.applicationId) throw ApiError.notFound("Request not found.");
  const { job } = await loadApplicationTarget(input.workspaceId, request.applicationId);
  const actorJobs = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "collab:write",
    targets: [job],
  });
  if (!actorJobs.has(job.id)) throw ApiError.notFound("Request not found.");
  await db
    .update(interviewFeedbackRequests)
    .set({ status: "waived", updatedAt: new Date() })
    .where(
      and(
        eq(interviewFeedbackRequests.id, request.id),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    );
}

/**
 * A scorecard on an application fulfils the author's open requests for it.
 * Called by the scorecard writer inside its transaction.
 */
export async function fulfilApplicationFeedbackRequests(
  executor: Executor,
  input: {
    workspaceId: string;
    applicationId: string;
    userId: string;
    scorecardId: string;
  },
): Promise<void> {
  await executor
    .update(interviewFeedbackRequests)
    .set({ status: "submitted", scorecardId: input.scorecardId, updatedAt: new Date() })
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.applicationId, input.applicationId),
        eq(interviewFeedbackRequests.userId, input.userId),
        isNull(interviewFeedbackRequests.interviewId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    );
}

/** Whether the user has been asked, and has not yet answered, for feedback on the application. */
export async function hasOpenFeedbackRequest(input: {
  workspaceId: string;
  applicationId: string;
  userId: string;
}): Promise<boolean> {
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(interviewFeedbackRequests)
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.applicationId, input.applicationId),
        eq(interviewFeedbackRequests.userId, input.userId),
        isNull(interviewFeedbackRequests.interviewId),
        eq(interviewFeedbackRequests.status, "pending"),
      ),
    )
    .limit(1);
  return Boolean(row);
}
