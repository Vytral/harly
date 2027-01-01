import "server-only";

import { announceRunFinished } from "@/features/comms/milestones";
import { and, eq, inArray, max, sql } from "drizzle-orm";

import { db, evaluationJobs, evaluationRubrics, evaluationRuns, type EvaluationRun } from "@harly/db";

import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";
import { emitWebhookEvent, webhookOptionsAfterPersist } from "@/server/webhooks/emit";

import type { CancelReason, PauseReason, RunKind } from "./run-types";

/**
 * State changes of a re-evaluation run. No permission checks: callers make
 * them. A run row is always locked before its job rows.
 *
 * `evaluation_jobs.status` of a run's job: pending, running, failed (will be
 * retried), paused, completed, unchanged, skipped, dead_letter, canceled.
 * `last_error` holds a reason code, never text.
 */

const log = createLogger("evaluation-runs");

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const ACTIVE_RUN = ["queued", "running"] as const;
export const UNFINISHED_JOB = ["pending", "running", "failed", "paused"];

/** The criteria column of a run for a job that has none published. */
export const IMPLICIT_RUN_HASH = "implicit-run";

/** Jobs of a run are keyed by its kind, which fixes the permission it needs. */
export function runKindOf(dedupeKey: string): RunKind {
  return dedupeKey.startsWith("rate:") ? "rate" : "reevaluate";
}

export const RUN_PERMISSION = { rate: "collab:write", reevaluate: "jobs:edit" } as const;

export async function lockRun(tx: Tx, runId: string): Promise<EvaluationRun | null> {
  const [run] = await tx.select().from(evaluationRuns).where(eq(evaluationRuns.id, runId)).for("update");
  return run ?? null;
}

export function isActive(run: EvaluationRun): boolean {
  return run.status === "queued" || run.status === "running";
}

export async function publishedRubricId(
  workspaceId: string,
  jobId: string,
  database: Pick<typeof db, "select"> = db,
): Promise<{ id: string; version: number } | null> {
  const [row] = await database
    .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        eq(evaluationRubrics.jobId, jobId),
        eq(evaluationRubrics.status, "published"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The row an implicit run points at. Call under the job's criteria lock. */
export async function implicitRunRubric(tx: Tx, workspaceId: string, jobId: string): Promise<string> {
  const scope = and(eq(evaluationRubrics.workspaceId, workspaceId), eq(evaluationRubrics.jobId, jobId));
  const [existing] = await tx
    .select({ id: evaluationRubrics.id })
    .from(evaluationRubrics)
    .where(and(scope, eq(evaluationRubrics.configHash, IMPLICIT_RUN_HASH)))
    .limit(1);
  if (existing) return existing.id;
  const [latest] = await tx.select({ version: max(evaluationRubrics.version) }).from(evaluationRubrics).where(scope);
  const [created] = await tx
    .insert(evaluationRubrics)
    .values({
      workspaceId,
      jobId,
      version: Number(latest?.version ?? 0) + 1,
      status: "system_default",
      configHash: IMPLICIT_RUN_HASH,
      publishedAt: null,
    })
    .returning({ id: evaluationRubrics.id });
  return created!.id;
}

/** A run keeps to the criteria it was started for; newer ones end it. */
export async function isSuperseded(run: EvaluationRun, database: Pick<typeof db, "select"> = db) {
  const published = await publishedRubricId(run.workspaceId, run.jobId, database);
  if (!published) {
    const [mine] = await database
      .select({ configHash: evaluationRubrics.configHash })
      .from(evaluationRubrics)
      .where(eq(evaluationRubrics.id, run.rubricId))
      .limit(1);
    return mine?.configHash !== IMPLICIT_RUN_HASH;
  }
  return published.id !== run.rubricId;
}

/**
 * Stop the waiting jobs so the run can be resumed. Jobs a worker holds finish;
 * `held` is one the caller holds and gives back.
 */
export async function pauseRunJobs(
  tx: Tx,
  runId: string,
  reason: PauseReason,
  held?: { jobId: string; workerId: string },
): Promise<number> {
  const released = held
    ? sql` or (${evaluationJobs.id} = ${held.jobId} and ${evaluationJobs.lockedBy} = ${held.workerId})`
    : sql``;
  const paused = await tx
    .update(evaluationJobs)
    .set({ status: "paused", lastError: reason, nextRetryAt: null, lockedAt: null, lockedBy: null, updatedAt: new Date() })
    .where(
      and(
        eq(evaluationJobs.runId, runId),
        sql`(${evaluationJobs.status} in ('pending', 'failed')${released})`,
      ),
    )
    .returning({ id: evaluationJobs.id });
  if (paused.length > 0) {
    await tx.update(evaluationRuns).set({ status: "queued", updatedAt: new Date() }).where(eq(evaluationRuns.id, runId));
  }
  return paused.length;
}

export async function cancelRunJobs(
  tx: Tx,
  runId: string,
  reason: CancelReason,
  held?: { jobId: string; workerId: string },
): Promise<void> {
  const released = held
    ? sql` or (${evaluationJobs.id} = ${held.jobId} and ${evaluationJobs.lockedBy} = ${held.workerId})`
    : sql``;
  await tx
    .update(evaluationJobs)
    .set({ status: "canceled", lastError: reason, nextRetryAt: null, lockedAt: null, lockedBy: null, updatedAt: new Date() })
    .where(
      and(
        eq(evaluationJobs.runId, runId),
        sql`(${evaluationJobs.status} in ('pending', 'failed', 'paused')${released})`,
      ),
    );
  await tx.update(evaluationRuns).set({ status: "canceled", updatedAt: new Date() }).where(eq(evaluationRuns.id, runId));
}

/**
 * Complete a run with nothing left to evaluate, once. The returned event must
 * be delivered with `deliverRunCompleted` after the commit.
 */
export async function completeIfFinished(tx: Tx, run: EvaluationRun): Promise<PersistedDomainEvent | null> {
  if (!isActive(run)) return null;
  const [left] = await tx
    .select({ id: evaluationJobs.id })
    .from(evaluationJobs)
    .where(and(eq(evaluationJobs.runId, run.id), inArray(evaluationJobs.status, UNFINISHED_JOB)))
    .limit(1);
  if (left) return null;
  const [done] = await tx
    .update(evaluationRuns)
    .set({ status: "completed", updatedAt: new Date() })
    .where(eq(evaluationRuns.id, run.id))
    .returning();
  return persistDomainEvent(tx, {
    name: "evaluation_run.completed",
    workspaceId: run.workspaceId,
    actorId: run.createdById ?? undefined,
    aggregateType: "job",
    aggregateId: run.jobId,
    payload: {
      job: { id: run.jobId },
      runId: run.id,
      total: done!.total,
      failed: done!.failed,
      fellBack: done!.fellBack,
    },
  });
}

/** The one thing a run announces; it emits nothing per application. */
export async function deliverRunCompleted(workspaceId: string, event: PersistedDomainEvent | null) {
  if (!event) return;
  try {
    await publishPersistedDomainEvents([event]);
    await emitWebhookEvent(workspaceId, "evaluation_run.completed", event.payload, webhookOptionsAfterPersist(event));
  } catch (error) {
    log.error({ error, workspaceId }, "evaluation_run.completed delivery failed");
  }
  const { runId } = event.payload as { runId: string };
  await announceRunFinished(workspaceId, runId);
}
