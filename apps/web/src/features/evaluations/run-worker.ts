import "server-only";

import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  evaluationJobs,
  evaluationRubrics,
  evaluationRuns,
  workspaceSettings,
  type EvaluationRun,
} from "@harly/db";

import { actorCanAccess, actorHoldsPermission, resolveActorAccess } from "@/features/workspaces/actor-access";
import { monthlyBudget } from "@/lib/ai/budget";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { createLogger } from "@/lib/logger";

import { evaluateApplication } from "./evaluate";
import {
  ACTIVE_RUN,
  cancelRunJobs,
  completeIfFinished,
  deliverRunCompleted,
  IMPLICIT_RUN_HASH,
  isActive,
  isSuperseded,
  lockRun,
  pauseRunJobs,
  RUN_PERMISSION,
  runKindOf,
} from "./run-state";
import type { FailReason, PauseReason, SkipReason } from "./run-types";
import { EvaluationLeaseLostError, type EvaluationJobLease } from "./service";

/**
 * The work of re-evaluation runs, driven by the `evaluation-jobs` cron. A job is
 * claimed in a short transaction that also checks the workspace's concurrency
 * and monthly budget; no connection is held while the model answers. A worker
 * that dies leaves its claim to expire.
 */

const log = createLogger("evaluation-runs");

/** Same age at which the queue considers any evaluation abandoned. */
const LOCK_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
/** No more are claimed after this; those in flight finish. */
const CLAIM_FOR_MS = 4 * 60_000;
const MAX_ITEMS = 500;
const SLOTS = 8;
/** Evaluations at once per workspace when it set no number of its own. */
export const DEFAULT_CONCURRENCY = 4;
/** A local model serves one request at a time unless told otherwise. */
const LOCAL_PROVIDERS = ["ollama", "openai-compatible"];
/** This many rules fallbacks in a row mean the provider is down. */
export const FALLBACKS_BEFORE_PAUSE = 5;

type Claim = { run: EvaluationRun; job: typeof evaluationJobs.$inferSelect; lease: EvaluationJobLease };

export type RunTick = { claimed: number; succeeded: number; failed: number };

function abandoned(before: Date) {
  return and(
    eq(evaluationJobs.status, "running"),
    or(isNull(evaluationJobs.lockedAt), lte(evaluationJobs.lockedAt, before)),
  );
}

function claimable(now: Date, reclaimBefore: Date) {
  return or(
    and(
      inArray(evaluationJobs.status, ["pending", "failed"]),
      or(isNull(evaluationJobs.nextRetryAt), lte(evaluationJobs.nextRetryAt, now)),
    ),
    and(abandoned(reclaimBefore), lt(evaluationJobs.attempts, MAX_ATTEMPTS)),
  );
}

/** Give up on jobs that keep killing their worker, and close finished runs. */
async function recoverRuns(now: Date) {
  const reclaimBefore = new Date(now.getTime() - LOCK_TTL_MS);
  const active = await db
    .select({ id: evaluationRuns.id })
    .from(evaluationRuns)
    .where(inArray(evaluationRuns.status, [...ACTIVE_RUN]));
  // What a canceled run left behind a dead worker.
  await db.execute(sql`
    update evaluation_jobs j set status = 'canceled', last_error = 'canceled', locked_at = null, locked_by = null
    from evaluation_runs r
    where r.id = j.run_id and r.status = 'canceled' and j.status = 'running'
      and (j.locked_at is null or j.locked_at <= ${reclaimBefore.toISOString()}::timestamptz)
  `);
  for (const { id } of active) {
    const [workspaceId, event] = await db.transaction(async (tx) => {
      const run = await lockRun(tx, id);
      if (!run || !isActive(run)) return [null, null] as const;
      const dead = await tx
        .update(evaluationJobs)
        .set({ status: "dead_letter", lastError: "interrupted" satisfies FailReason, lockedAt: null, lockedBy: null, updatedAt: now })
        .where(
          and(
            eq(evaluationJobs.runId, id),
            abandoned(reclaimBefore),
            sql`${evaluationJobs.attempts} >= ${MAX_ATTEMPTS}`,
          ),
        )
        .returning({ id: evaluationJobs.id });
      if (dead.length > 0) {
        await tx
          .update(evaluationRuns)
          .set({ failed: sql`${evaluationRuns.failed} + ${dead.length}` })
          .where(eq(evaluationRuns.id, id));
      }
      return [run.workspaceId, await completeIfFinished(tx, run)] as const;
    });
    if (workspaceId) await deliverRunCompleted(workspaceId, event);
  }
}

/** Active runs with something to claim, least recently served first. */
async function runnableRuns(now: Date) {
  const reclaimBefore = new Date(now.getTime() - LOCK_TTL_MS);
  return db
    .select({ id: evaluationRuns.id, workspaceId: evaluationRuns.workspaceId })
    .from(evaluationRuns)
    .where(
      and(
        inArray(evaluationRuns.status, [...ACTIVE_RUN]),
        sql`exists (select 1 from ${evaluationJobs} where ${evaluationJobs.runId} = ${evaluationRuns.id} and ${claimable(now, reclaimBefore)})`,
        sql`not exists (select 1 from ${evaluationJobs} where ${evaluationJobs.runId} = ${evaluationRuns.id} and ${evaluationJobs.status} = 'paused')`,
      ),
    )
    .orderBy(asc(evaluationRuns.updatedAt));
}

async function concurrencyOf(
  run: EvaluationRun,
  database: Pick<typeof db, "select">,
): Promise<number> {
  if (run.engine === "rules") return DEFAULT_CONCURRENCY;
  const [settings] = await database
    .select({ concurrency: workspaceSettings.aiConcurrency })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, run.workspaceId))
    .limit(1);
  return settings?.concurrency ?? (LOCAL_PROVIDERS.includes(run.provider ?? "") ? 1 : DEFAULT_CONCURRENCY);
}

/**
 * Take one job of a run if its workspace has room and budget for it. Claims of
 * one workspace are serialized, so two schedulers cannot both pass the check;
 * a running job is the reservation of its estimated tokens.
 */
export async function claimRunJob(
  ref: { id: string; workspaceId: string },
  workerId: string,
): Promise<Claim | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`evaluation-claim:${ref.workspaceId}`}, 0))`);
    const run = await lockRun(tx, ref.id);
    if (!run || !isActive(run)) return null;
    const now = new Date();
    const reclaimBefore = new Date(now.getTime() - LOCK_TTL_MS);
    const [paused] = await tx
      .select({ id: evaluationJobs.id })
      .from(evaluationJobs)
      .where(and(eq(evaluationJobs.runId, run.id), eq(evaluationJobs.status, "paused")))
      .limit(1);
    if (paused) return null;

    const [busy] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(evaluationJobs)
      .where(
        and(
          eq(evaluationJobs.workspaceId, run.workspaceId),
          eq(evaluationJobs.status, "running"),
          sql`${evaluationJobs.lockedAt} > ${reclaimBefore.toISOString()}::timestamptz`,
        ),
      );
    const running = busy!.n;
    if (running >= (await concurrencyOf(run, tx))) return null;
    if (run.engine === "ai") {
      const budget = await monthlyBudget(run.workspaceId, tx);
      if (budget) {
        const perJob = Math.ceil((run.estimatedTokens ?? 0) / Math.max(1, run.total));
        if (budget.left === 0 || budget.used + perJob > budget.limit) {
          await pauseRunJobs(tx, run.id, "limit");
          return null;
        }
        // Room, but not while those in flight spend it.
        if (budget.used + (running + 1) * perJob > budget.limit) return null;
      }
    }

    const [next] = await tx
      .select({ id: evaluationJobs.id })
      .from(evaluationJobs)
      .where(and(eq(evaluationJobs.runId, run.id), claimable(now, reclaimBefore)))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [job] = await tx
      .update(evaluationJobs)
      .set({
        status: "running",
        attempts: sql`${evaluationJobs.attempts} + 1`,
        nextRetryAt: null,
        startedAt: now,
        lockedAt: now,
        lockedBy: workerId,
        updatedAt: now,
      })
      .where(eq(evaluationJobs.id, next.id))
      .returning();
    await tx.update(evaluationRuns).set({ status: "running", updatedAt: now }).where(eq(evaluationRuns.id, run.id));
    return { run, job: job!, lease: { jobId: job!.id, workerId } };
  });
}

type Settlement =
  | { status: "completed" | "unchanged"; fellBack: boolean }
  | { status: "skipped"; reason: SkipReason }
  | { status: "failed" | "dead_letter"; reason: FailReason };

/**
 * Record what became of a claimed job, and the tokens it used. The job is left
 * alone when the claim was lost: whoever holds it counts it.
 */
async function settle(claim: Claim, result: Settlement | null, tokens: number) {
  const { run, lease } = claim;
  const event = await db.transaction(async (tx) => {
    const current = await lockRun(tx, run.id);
    if (!current) return null;
    const spent = { usedTokens: sql`${evaluationRuns.usedTokens} + ${tokens}` };
    const retryAt = result?.status === "failed" ? new Date(Date.now() + 60_000 * 2 ** claim.job.attempts) : null;
    const held = result
      ? await tx
          .update(evaluationJobs)
          .set({
            // A canceled run retries nothing.
            status: result.status === "failed" && !isActive(current) ? "canceled" : result.status,
            lastError: "reason" in result ? result.reason : "fellBack" in result && result.fellBack ? "fell_back" : null,
            nextRetryAt: retryAt,
            completedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(evaluationJobs.id, lease.jobId),
              eq(evaluationJobs.status, "running"),
              eq(evaluationJobs.lockedBy, lease.workerId),
            ),
          )
          .returning({ id: evaluationJobs.id })
      : [];
    const counted = held.length > 0 ? result : null;
    await tx
      .update(evaluationRuns)
      .set({
        ...spent,
        ...(counted?.status === "completed" ? { done: sql`${evaluationRuns.done} + 1` } : {}),
        ...(counted?.status === "dead_letter" ? { failed: sql`${evaluationRuns.failed} + 1` } : {}),
        ...(counted && "fellBack" in counted && counted.fellBack
          ? { fellBack: sql`${evaluationRuns.fellBack} + 1` }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(evaluationRuns.id, run.id));
    return counted ? completeIfFinished(tx, current) : null;
  });
  await deliverRunCompleted(run.workspaceId, event);
}

async function pause(claim: Claim, reason: PauseReason) {
  await db.transaction(async (tx) => {
    const run = await lockRun(tx, claim.run.id);
    if (!run) return;
    if (isActive(run)) await pauseRunJobs(tx, run.id, reason, claim.lease);
    // Canceled meanwhile: give the job back as canceled.
    else await cancelRunJobs(tx, run.id, "canceled", claim.lease);
  });
}

/** Returns how the job ended, for the tick's counters. */
async function processClaim(claim: Claim, fallbacks: Map<string, number>): Promise<"succeeded" | "failed" | "none"> {
  const { run, job, lease } = claim;
  const { workspaceId } = run;
  let tokens = 0;
  const stored: Promise<void>[] = [];
  try {
    // Read again for every job: a role change stops the run at the next one.
    const access = run.createdById ? await resolveActorAccess(workspaceId, run.createdById) : null;
    if (
      !access ||
      !actorHoldsPermission(access, RUN_PERMISSION[runKindOf(job.dedupeKey)]) ||
      !(await actorCanAccess(access, "job", run.jobId))
    ) {
      await pause(claim, "forbidden");
      return "none";
    }
    if (await isSuperseded(run)) {
      await db.transaction(async (tx) => {
        // Also when another slot already canceled it: this job is still held.
        if (await lockRun(tx, run.id)) await cancelRunJobs(tx, run.id, "superseded", lease);
      });
      return "none";
    }
    const [application] = await db
      .select({
        status: applications.status,
        deletedAt: candidates.deletedAt,
        anonymizedAt: candidates.anonymizedAt,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, job.applicationId)))
      .limit(1);
    if (!application || application.deletedAt || application.anonymizedAt) {
      await settle(claim, { status: "skipped", reason: "gone" }, 0);
      return "none";
    }
    if (!run.includeClosed && application.status !== "active") {
      await settle(claim, { status: "skipped", reason: "closed" }, 0);
      return "none";
    }
    // Rules would quietly replace AI scores if the provider was removed.
    if (run.engine === "ai" && !(await getWorkspaceAiConfig(workspaceId, { consumeDemoBudget: false }))) {
      await pause(claim, "ai_unavailable");
      return "none";
    }
    const [rubric] = await db
      .select({ configHash: evaluationRubrics.configHash })
      .from(evaluationRubrics)
      .where(eq(evaluationRubrics.id, run.rubricId))
      .limit(1);
    const outcome = await evaluateApplication({
      workspaceId,
      applicationId: job.applicationId,
      actor: { id: access.userId },
      trigger: "run",
      engine: run.engine,
      rubricId: rubric?.configHash === IMPLICIT_RUN_HASH ? null : run.rubricId,
      lease,
      onUsage: (used, write) => {
        tokens += used;
        stored.push(write);
      },
    });
    // The budget of the next claim reads these rows.
    await Promise.all(stored);
    if (!outcome) {
      await settle(claim, { status: "skipped", reason: "gone" }, tokens);
      return "none";
    }
    const fellBack = run.engine === "ai" && outcome.source === "rules";
    await settle(claim, { status: outcome.changed ? "completed" : "unchanged", fellBack }, tokens);
    const inARow = fellBack ? (fallbacks.get(run.id) ?? 0) + 1 : 0;
    fallbacks.set(run.id, inARow);
    if (inARow >= FALLBACKS_BEFORE_PAUSE) await pause(claim, "ai_failing");
    return "succeeded";
  } catch (error) {
    await Promise.all(stored);
    if (error instanceof EvaluationLeaseLostError) {
      // Either another worker holds the job, and this changes nothing, or the
      // candidate was anonymized while the model answered.
      await settle(claim, { status: "skipped", reason: "gone" }, tokens);
      return "none";
    }
    // The claim is given back; the run resumes when a person says so.
    if (isAiLimitError(error)) {
      await settle(claim, null, tokens);
      await pause(claim, "limit");
      return "none";
    }
    // The message can quote the candidate's material: log the kind only.
    log.error({ runId: run.id, error: error instanceof Error ? error.name : "unknown" }, "run evaluation failed");
    await settle(
      claim,
      { status: job.attempts >= MAX_ATTEMPTS ? "dead_letter" : "failed", reason: "error" },
      tokens,
    );
    return "failed";
  }
}

/**
 * One scheduler tick. Workspaces take turns: the next job goes to the one that
 * got the fewest in this tick, then to the run served longest ago.
 */
export async function processEvaluationRuns(input: {
  workerId: string;
  claimForMs?: number;
  maxItems?: number;
  slots?: number;
}): Promise<RunTick> {
  const deadline = Date.now() + (input.claimForMs ?? CLAIM_FOR_MS);
  const maxItems = input.maxItems ?? MAX_ITEMS;
  await recoverRuns(new Date());

  const served = new Map<string, number>();
  const fallbacks = new Map<string, number>();
  const tick: RunTick = { claimed: 0, succeeded: 0, failed: 0 };

  async function take(): Promise<Claim | null> {
    if (tick.claimed >= maxItems || Date.now() >= deadline) return null;
    const runs = await runnableRuns(new Date());
    runs.sort((a, b) => (served.get(a.workspaceId) ?? 0) - (served.get(b.workspaceId) ?? 0));
    for (const run of runs) {
      const claim = await claimRunJob(run, input.workerId);
      if (claim) {
        served.set(run.workspaceId, (served.get(run.workspaceId) ?? 0) + 1);
        tick.claimed += 1;
        return claim;
      }
    }
    return null;
  }

  // Slots choose one at a time, so the turns are counted correctly.
  let turn: Promise<unknown> = Promise.resolve();
  const next = () => {
    const mine = turn.then(take);
    turn = mine.catch(() => null);
    return mine;
  };
  const slot = async () => {
    for (let claim = await next(); claim; claim = await next()) {
      const ended = await processClaim(claim, fallbacks);
      if (ended !== "none") tick[ended] += 1;
    }
  };
  await Promise.all(Array.from({ length: input.slots ?? SLOTS }, slot));
  return tick;
}
