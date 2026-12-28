import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  evaluationRuns,
  interviewFeedbackRequests,
  interviews,
  jobs,
  workspaceSettings,
} from "@harly/db";

import { createLogger } from "@/lib/logger";

import type { CommsDatabase } from "./decide";
import { notify } from "./notify";

/**
 * The notices for something that was waited for. Each is one per case (its
 * dedupe key), goes by the reader's preferences, and none may fail what led to it.
 */

const log = createLogger("comms-milestones");

/** A re-evaluation somebody started has finished. */
export async function announceRunFinished(workspaceId: string, runId: string): Promise<void> {
  try {
    const [run] = await db
      .select({
        userId: evaluationRuns.createdById,
        jobId: evaluationRuns.jobId,
        done: evaluationRuns.done,
        failed: evaluationRuns.failed,
        job: jobs.title,
      })
      .from(evaluationRuns)
      .innerJoin(jobs, eq(jobs.id, evaluationRuns.jobId))
      .where(and(eq(evaluationRuns.workspaceId, workspaceId), eq(evaluationRuns.id, runId)));
    if (!run?.userId) return;
    await notify({
      workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "operations", recipients: [run.userId], jobId: run.jobId },
      notificationType: "evaluation_run_finished",
      dedupeKey: `evaluation-run-finished:${runId}`,
      href: `/dashboard/jobs/${run.jobId}`,
      copy: { key: "evaluationRunFinished", values: { job: run.job, count: run.done, failed: run.failed } },
    });
  } catch (error) {
    log.error({ error, workspaceId }, "the finished-run notice failed");
  }
}

/** An import that read a source and waits for somebody to look before it writes. */
export async function announceImportReady(input: {
  workspaceId: string;
  runId: string;
  userId: string;
  found: number;
}): Promise<void> {
  try {
    await notify({
      workspaceId: input.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "operations", recipients: [input.userId] },
      notificationType: "import.ready_to_review",
      dedupeKey: `import-ready:${input.runId}`,
      href: `/dashboard/candidates/import/${input.runId}`,
      copy: { key: "importReadyToReview", values: { count: input.found } },
    });
  } catch (error) {
    log.error({ error, workspaceId: input.workspaceId }, "the import-ready notice failed");
  }
}

/**
 * Nobody owes feedback any more on an interview, or on what a teammate asked
 * about an application. Waived requests do not count as answers, so a canceled
 * interview announces nothing.
 */
export async function announceAllFeedback(
  input: AllFeedback,
  caller?: CommsDatabase,
): Promise<void> {
  try {
    // In a caller's transaction, a failed statement would abort all of it even
    // though the error is caught here: a savepoint keeps the failure in here.
    if (caller) await (caller as typeof db).transaction((savepoint) => tellAllFeedback(input, savepoint));
    else await tellAllFeedback(input, db);
  } catch (error) {
    log.error({ error, workspaceId: input.workspaceId }, "the all-feedback notice failed");
  }
}

type AllFeedback = { workspaceId: string; applicationId: string; interviewId?: string; actorUserId: string | null };

async function tellAllFeedback(input: AllFeedback, database: CommsDatabase): Promise<void> {
  const { workspaceId, applicationId, interviewId } = input;
  const reader = database as typeof db;
  const [counts] = await reader
    .select({
      total: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) filter (where ${interviewFeedbackRequests.status} = 'pending')::int`,
      submitted: sql<number>`count(*) filter (where ${interviewFeedbackRequests.status} = 'submitted')::int`,
    })
    .from(interviewFeedbackRequests)
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, workspaceId),
        interviewId
          ? eq(interviewFeedbackRequests.interviewId, interviewId)
          : and(
              eq(interviewFeedbackRequests.applicationId, applicationId),
              isNull(interviewFeedbackRequests.interviewId),
            ),
      ),
    );
  if (!counts || counts.pending > 0 || counts.submitted === 0) return;
  const [about] = await reader
    .select({
      candidateId: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      job: jobs.title,
      masked: workspaceSettings.aiResumeAnonymization,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, applications.workspaceId))
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)));
  if (!about) return;
  await notify(
    {
      workspaceId,
      actorUserId: input.actorUserId,
      surface: "system",
      event: { kind: "team", type: "application.progress", applicationId },
      notificationType: "feedback_all_submitted",
      // A later request makes a new round.
      dedupeKey: `feedback-all:${interviewId ?? applicationId}:${counts.total}`,
      href: `/dashboard/candidates/${about.candidateId}?application=${applicationId}`,
      // Review without names: the stored text never holds one.
      copy: about.masked
        ? { key: "feedbackAllSubmittedHidden", values: { job: about.job } }
        : {
            key: "feedbackAllSubmitted",
            values: { candidateName: `${about.firstName} ${about.lastName}`.trim(), job: about.job },
          },
      metadata: { applicationId },
    },
    database,
  );
}

/** The application of an interview, for callers that only hold the interview. */
export async function applicationOfInterview(workspaceId: string, interviewId: string, database: CommsDatabase = db) {
  const [row] = await (database as typeof db)
    .select({ applicationId: interviews.applicationId })
    .from(interviews)
    .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)));
  return row?.applicationId ?? null;
}
