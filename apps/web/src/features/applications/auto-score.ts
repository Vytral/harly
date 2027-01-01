import { storableError } from "@/lib/sanitize-error";
import "server-only";

import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { applications, db, workspaceSettings } from "@harly/db";

import { evaluateApplication } from "@/features/evaluations/evaluate";
import {
  claimEvaluationJob,
  enqueueCandidateEvaluationJob,
  EvaluationLeaseLostError,
  markEvaluationJobCompleted,
  markEvaluationJobFailed,
  type EvaluationJobLease,
} from "@/features/evaluations/service";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { createLogger } from "@/lib/logger";

const log = createLogger("auto-score");

/**
 * Fire-and-forget: score a new application if auto-score is enabled for the
 * workspace. Never throws , failures are logged only.
 *
 * With `claimed` it runs a job the evaluation worker already holds, and rethrows
 * failures so the worker can count them.
 */
export async function scheduleAutoScore(
  applicationId: string,
  workspaceId: string,
  claimed?: EvaluationJobLease,
): Promise<void> {
  let lease: EvaluationJobLease | null = claimed ?? null;
  try {
    // Check auto-score setting first , cheap query, skip early if disabled.
    const [settings] = await db
      .select({ aiAutoScore: workspaceSettings.aiAutoScore })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1);

    if (!settings?.aiAutoScore) {
      if (lease) await markEvaluationJobCompleted(lease);
      return;
    }

    if (!lease) {
      const [application] = await db
        .select({ candidateId: applications.candidateId, jobId: applications.jobId })
        .from(applications)
        .where(
          and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)),
        )
        .limit(1);
      if (!application) return;
      const queueJob = await enqueueCandidateEvaluationJob({
        workspaceId,
        applicationId,
        ...application,
      });
      const inline = { jobId: queueJob.id, workerId: `inline:${randomUUID()}` };
      if (!(await claimEvaluationJob(inline))) return;
      lease = inline;
    }

    await evaluateApplication({
      workspaceId,
      applicationId,
      actor: null,
      trigger: "auto",
      lease,
    });
    await markEvaluationJobCompleted(lease);
  } catch (error) {
    // At the monthly limit a stored AI evaluation stays; nothing to retry.
    if (isAiLimitError(error) && lease) {
      await markEvaluationJobCompleted(lease);
      return;
    }
    if (error instanceof EvaluationLeaseLostError) {
      log.warn({ applicationId }, "Auto-score result discarded, another worker took over");
      return;
    }
    if (lease) {
      await markEvaluationJobFailed(
        lease,
        storableError(error, "Automatic evaluation failed."),
      );
    }
    log.error({ error, applicationId }, "Auto-score failed for application");
    if (claimed) throw error;
  }
}

/**
 * The `ai_score` automation action: evaluate, and emit `evaluation.completed`
 * so a later step can branch on the result. Never throws.
 */
export async function evaluateApplicationForWorkflow(input: {
  workspaceId: string;
  applicationId: string;
  actorUserId?: string | null;
  database?: typeof db;
  /**
   * The workflow run causing this evaluation, if any. Propagated as
   * `parentRunId` on the `evaluation.completed` event so the existing
   * lineage-depth guard in dispatchWorkflowEvent (MAX_LINEAGE_DEPTH) can stop
   * a workflow that re-triggers ai_score on its own evaluation output from
   * looping indefinitely. Omitted for callers outside a workflow run.
   */
  runId?: string;
}): Promise<{
  success: boolean;
  /** Null when there is not enough information to score. */
  score?: number | null;
  evidenceCoverage?: number | null;
  evidenceCoverageBasis?: string | null;
  recommendation?: string;
  evaluationId?: string;
  error?: string;
}> {
  try {
    const outcome = await evaluateApplication({
      workspaceId: input.workspaceId,
      applicationId: input.applicationId,
      actor: input.actorUserId ? { id: input.actorUserId } : null,
      trigger: "workflow",
      parentRunId: input.runId,
      database: input.database,
    });
    if (!outcome) return { success: false, error: "Application not found for evaluation." };
    return {
      success: true,
      score: outcome.score,
      evidenceCoverage: outcome.evidenceCoverage,
      evidenceCoverageBasis: outcome.evidenceCoverageBasis,
      recommendation: outcome.recommendation,
      evaluationId: outcome.evaluationId!,
    };
  } catch (error) {
    return {
      success: false,
      error: storableError(error, "Candidate evaluation failed."),
    };
  }
}
