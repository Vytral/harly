import "server-only";

import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  evaluationJobs,
  evaluationRubrics,
  evaluationRuns,
  jobs,
  user,
  type EvaluationRun,
  type Job,
} from "@harly/db";

import { can, requireJobPermission } from "@/features/workspaces/permissions-server";
import type { Permission } from "@/features/workspaces/permissions";
import { monthlyBudget } from "@/lib/ai/budget";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { logAuditEvent } from "@/lib/audit-log";

import {
  countRunTargets,
  estimatePerApplication,
  runTargets,
  type RunScope,
} from "./run-estimate";
import {
  cancelRunJobs,
  completeIfFinished,
  deliverRunCompleted,
  implicitRunRubric,
  isActive,
  isSuperseded,
  lockRun,
  pauseRunJobs,
  publishedRubricId,
  RUN_PERMISSION,
  runKindOf,
} from "./run-state";
import {
  RUN_PROBLEMS_PAGE,
  type CancelReason,
  type PauseReason,
  type RunActionResult,
  type RunEstimate,
  type RunKind,
  type RunProblems,
  type RunSummary,
} from "./run-types";

/**
 * Re-evaluation runs as a person asks for them. Every function checks
 * permission and job scope itself. Nothing here returns a score or a verdict,
 * so blind feedback has nothing to hide.
 */

type Caller = { workspaceId: string; userId: string; email: string; job: Job };

async function authorize(permission: Permission, jobId: string): Promise<Caller | "forbidden" | "not_found"> {
  let context;
  try {
    context = await requireJobPermission(permission, jobId);
  } catch {
    return "forbidden";
  }
  const workspaceId = context.organization.id;
  const [job] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)))
    .limit(1);
  return job ? { workspaceId, userId: context.user.id, email: context.user.email, job } : "not_found";
}

async function activeRunId(workspaceId: string, jobId: string): Promise<string | null> {
  const [run] = await db
    .select({ id: evaluationRuns.id })
    .from(evaluationRuns)
    .where(
      and(
        eq(evaluationRuns.workspaceId, workspaceId),
        eq(evaluationRuns.jobId, jobId),
        inArray(evaluationRuns.status, ["queued", "running"]),
      ),
    )
    .limit(1);
  return run?.id ?? null;
}

/** What starting a run would do and cost. Nothing is written. */
export async function estimateRun(
  jobId: string,
  options: { includeClosed?: boolean } = {},
): Promise<RunActionResult<{ estimate: RunEstimate }>> {
  const caller = await authorize("jobs:edit", jobId);
  if (typeof caller === "string") return { ok: false, reason: caller };
  const { workspaceId, job } = caller;
  const aiConfig = await getWorkspaceAiConfig(workspaceId, { consumeDemoBudget: false });
  const published = await publishedRubricId(workspaceId, jobId);
  const scope = { includeClosed: options.includeClosed === true, onlyOutdated: false };
  const [people, each, budget, active] = await Promise.all([
    countRunTargets(runTargets({ workspaceId, job, scope, aiConfig, publishedId: published?.id ?? null })),
    estimatePerApplication({ workspaceId, job, aiConfig, publishedId: published?.id ?? null }),
    aiConfig ? monthlyBudget(workspaceId) : null,
    activeRunId(workspaceId, jobId),
  ]);
  return {
    ok: true,
    estimate: {
      people,
      engine: aiConfig ? "ai" : "rules",
      modelId: aiConfig?.modelId ?? null,
      rubricVersion: published?.version ?? null,
      aiCalls: { min: people * each.calls.min, max: people * each.calls.max },
      tokens: { min: people * each.tokens.min, max: people * each.tokens.max, basis: each.basis },
      budget: budget && { limit: budget.limit, used: budget.used, left: budget.left },
      activeRunId: active,
    },
  };
}

class NothingToEvaluate extends Error {}

/**
 * Queue a run. The scheduler's worker does the evaluating; publishing criteria
 * never calls this. `rate` is the older "rate the rest" action and keeps its
 * permission; `reevaluate` needs to be able to edit the job.
 */
export async function startRun(
  jobId: string,
  options: { includeClosed?: boolean; kind?: RunKind } = {},
): Promise<RunActionResult<{ runId: string; total: number }>> {
  const kind = options.kind ?? "reevaluate";
  const caller = await authorize(RUN_PERMISSION[kind], jobId);
  if (typeof caller === "string") return { ok: false, reason: caller };
  const { workspaceId, userId, job } = caller;
  const aiConfig = await getWorkspaceAiConfig(workspaceId, { consumeDemoBudget: false });
  const scope: RunScope = {
    includeClosed: kind === "reevaluate" && options.includeClosed === true,
    onlyOutdated: kind === "rate",
  };
  const each = await estimatePerApplication({
    workspaceId,
    job,
    aiConfig,
    publishedId: (await publishedRubricId(workspaceId, jobId))?.id ?? null,
  });

  let started: { runId: string; total: number } | null;
  try {
    started = await db.transaction(async (tx) => {
      // Publishing takes this lock too, so the version chosen is the current one.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`criteria:${workspaceId}:${jobId}`}, 0))`);
      const published = await publishedRubricId(workspaceId, jobId, tx);
      const [run] = await tx
        .insert(evaluationRuns)
        .values({
          workspaceId,
          jobId,
          rubricId: published?.id ?? (await implicitRunRubric(tx, workspaceId, jobId)),
          engine: aiConfig ? "ai" : "rules",
          provider: aiConfig?.provider ?? null,
          modelId: aiConfig?.modelId ?? null,
          includeClosed: scope.includeClosed,
          createdById: userId,
        })
        // One active run per job: a second start, however close, finds the first.
        .onConflictDoNothing()
        .returning({ id: evaluationRuns.id });
      if (!run) return null;
      const where = runTargets({ workspaceId, job, scope, aiConfig, publishedId: published?.id ?? null });
      const inserted = (await tx.execute(sql`
        insert into evaluation_jobs (workspace_id, application_id, candidate_id, job_id, dedupe_key, run_id)
        select a.workspace_id, a.id, a.candidate_id, a.job_id,
          ${`${kind === "rate" ? "rate" : "run"}:${run.id}:`} || a.id::text, ${run.id}::uuid
        ${where}
        returning 1
      `)) as unknown as unknown[];
      const total = inserted.length;
      if (total === 0) throw new NothingToEvaluate();
      await tx
        .update(evaluationRuns)
        .set({ total, estimatedTokens: aiConfig ? total * each.tokens.max : null })
        .where(eq(evaluationRuns.id, run.id));
      return { runId: run.id, total };
    });
  } catch (error) {
    if (error instanceof NothingToEvaluate) return { ok: false, reason: "nothing" };
    throw error;
  }
  if (!started) return { ok: false, reason: "active" };
  await audit(caller, "evaluation_run.started", { ...started, kind, includeClosed: scope.includeClosed });
  return { ok: true, ...started };
}

function audit(caller: Caller, action: string, metadata: Record<string, unknown>) {
  return logAuditEvent({
    workspaceId: caller.workspaceId,
    actorId: caller.userId,
    actorEmail: caller.email,
    action,
    resourceType: "job",
    resourceId: caller.job.id,
    metadata,
  });
}

/** A run of this workspace, for someone who may control runs of its kind. */
async function authorizeRun(runId: string): Promise<{ run: EvaluationRun; caller: Caller } | "forbidden" | "not_found"> {
  const [run] = await db.select().from(evaluationRuns).where(eq(evaluationRuns.id, runId)).limit(1);
  if (!run) return "not_found";
  const [job] = await db
    .select({ dedupeKey: evaluationJobs.dedupeKey })
    .from(evaluationJobs)
    .where(eq(evaluationJobs.runId, runId))
    .limit(1);
  const caller = await authorize(RUN_PERMISSION[job ? runKindOf(job.dedupeKey) : "reevaluate"], run.jobId);
  if (typeof caller === "string") return caller;
  // The permission was checked in the caller's workspace, not the run's.
  return caller.workspaceId === run.workspaceId ? { run, caller } : "not_found";
}

export async function pauseRun(runId: string): Promise<RunActionResult> {
  const found = await authorizeRun(runId);
  if (typeof found === "string") return { ok: false, reason: found };
  await db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    if (run && isActive(run)) await pauseRunJobs(tx, runId, "user");
  });
  await audit(found.caller, "evaluation_run.paused", { runId });
  return { ok: true };
}

/** Whoever resumes a run becomes the person it runs as. */
export async function resumeRun(runId: string): Promise<RunActionResult> {
  const found = await authorizeRun(runId);
  if (typeof found === "string") return { ok: false, reason: found };
  const { caller, run } = found;
  if (run.engine === "ai") {
    const budget = await monthlyBudget(run.workspaceId);
    const perItem = Math.ceil((run.estimatedTokens ?? 0) / Math.max(1, run.total));
    if (budget && (budget.left === 0 || budget.left < perItem)) return { ok: false, reason: "limit" };
  }
  const outcome = await db.transaction(async (tx) => {
    const current = await lockRun(tx, runId);
    if (!current || !isActive(current)) return { reason: "not_found" as const, event: null };
    if (await isSuperseded(current, tx)) {
      await cancelRunJobs(tx, runId, "superseded");
      return { reason: "superseded" as const, event: null };
    }
    await tx
      .update(evaluationJobs)
      .set({ status: "pending", lastError: null, attempts: 0, updatedAt: new Date() })
      .where(and(eq(evaluationJobs.runId, runId), eq(evaluationJobs.status, "paused")));
    await tx
      .update(evaluationRuns)
      .set({ createdById: caller.userId, updatedAt: new Date() })
      .where(eq(evaluationRuns.id, runId));
    return { reason: null, event: await completeIfFinished(tx, current) };
  });
  if (outcome.reason) return { ok: false, reason: outcome.reason };
  await deliverRunCompleted(run.workspaceId, outcome.event);
  await audit(caller, "evaluation_run.resumed", { runId });
  return { ok: true };
}

/** Evaluations already made stay; the ones being made finish. */
export async function cancelRun(runId: string): Promise<RunActionResult> {
  const found = await authorizeRun(runId);
  if (typeof found === "string") return { ok: false, reason: found };
  await db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    if (run && isActive(run)) await cancelRunJobs(tx, runId, "canceled");
  });
  await audit(found.caller, "evaluation_run.canceled", { runId });
  return { ok: true };
}

/** The job's runs, newest first. */
export async function listRuns(jobId: string, limit = 10): Promise<RunActionResult<{ runs: RunSummary[] }>> {
  const caller = await authorize("jobs:view", jobId);
  if (typeof caller === "string") return { ok: false, reason: caller };
  const rows = await db
    .select({ run: evaluationRuns, rubricVersion: evaluationRubrics.version, rubricStatus: evaluationRubrics.status, startedBy: user.name })
    .from(evaluationRuns)
    .innerJoin(evaluationRubrics, eq(evaluationRubrics.id, evaluationRuns.rubricId))
    .leftJoin(user, eq(user.id, evaluationRuns.createdById))
    .where(and(eq(evaluationRuns.workspaceId, caller.workspaceId), eq(evaluationRuns.jobId, jobId)))
    .orderBy(desc(evaluationRuns.createdAt))
    .limit(limit);
  const ids = rows.map((row) => row.run.id);
  const groups = ids.length
    ? await db
        .select({
          runId: evaluationJobs.runId,
          status: evaluationJobs.status,
          n: sql<number>`count(*)::int`,
          reason: sql<string | null>`max(${evaluationJobs.lastError})`,
          key: sql<string>`min(${evaluationJobs.dedupeKey})`,
        })
        .from(evaluationJobs)
        .where(inArray(evaluationJobs.runId, ids))
        .groupBy(evaluationJobs.runId, evaluationJobs.status)
    : [];
  return {
    ok: true,
    runs: rows.map(({ run, rubricVersion, rubricStatus, startedBy }) => {
      const mine = groups.filter((group) => group.runId === run.id);
      const of = (...statuses: string[]) =>
        mine.filter((group) => statuses.includes(group.status)).reduce((sum, group) => sum + group.n, 0);
      const reasonOf = (status: string) => mine.find((group) => group.status === status)?.reason ?? null;
      const paused = isActive(run) && of("paused") > 0;
      return {
        id: run.id,
        kind: mine[0] ? runKindOf(mine[0].key) : "reevaluate",
        status: paused ? "paused" : run.status,
        pauseReason: paused ? (reasonOf("paused") as PauseReason) : null,
        cancelReason: run.status === "canceled" ? (reasonOf("canceled") as CancelReason | null) : null,
        engine: run.engine,
        modelId: run.modelId,
        rubricVersion: rubricStatus === "system_default" ? null : rubricVersion,
        includeClosed: run.includeClosed,
        total: run.total,
        counts: {
          done: of("completed"),
          unchanged: of("unchanged"),
          failed: of("dead_letter"),
          skipped: of("skipped"),
          removed: Math.max(0, run.total - mine.reduce((sum, group) => sum + group.n, 0)),
          waiting: of("pending", "running", "failed", "paused"),
          canceled: of("canceled"),
        },
        fellBack: run.fellBack,
        usedTokens: run.usedTokens,
        estimatedTokens: run.estimatedTokens,
        startedBy,
        createdAt: run.createdAt.toISOString(),
        updatedAt: run.updatedAt.toISOString(),
      };
    }),
  };
}

/** Who was not evaluated, and why. Names only for those who may see candidates. */
export async function listRunProblems(runId: string, offset = 0): Promise<RunActionResult<RunProblems>> {
  const [run] = await db
    .select({ jobId: evaluationRuns.jobId, workspaceId: evaluationRuns.workspaceId })
    .from(evaluationRuns)
    .where(eq(evaluationRuns.id, runId))
    .limit(1);
  if (!run) return { ok: false, reason: "not_found" };
  const caller = await authorize("jobs:view", run.jobId);
  if (typeof caller === "string") return { ok: false, reason: caller };
  if (caller.workspaceId !== run.workspaceId) return { ok: false, reason: "not_found" };
  const named = await can("candidates:view");
  const where = and(eq(evaluationJobs.runId, runId), inArray(evaluationJobs.status, ["dead_letter", "skipped"]));
  const [[count], rows] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(evaluationJobs).where(where),
    db
      .select({
        applicationId: evaluationJobs.applicationId,
        status: evaluationJobs.status,
        reason: evaluationJobs.lastError,
        candidateId: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        deletedAt: candidates.deletedAt,
        anonymizedAt: candidates.anonymizedAt,
      })
      .from(evaluationJobs)
      .innerJoin(applications, eq(applications.id, evaluationJobs.applicationId))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(where)
      .orderBy(asc(evaluationJobs.status), asc(candidates.lastName), asc(evaluationJobs.id))
      .limit(RUN_PROBLEMS_PAGE)
      .offset(Math.max(0, Math.trunc(offset))),
  ]);
  return {
    ok: true,
    total: count!.total,
    items: rows.map((row) => {
      const visible = named && !row.deletedAt && !row.anonymizedAt;
      return {
        applicationId: row.applicationId,
        name: visible ? `${row.firstName} ${row.lastName}` : null,
        candidateId: visible ? row.candidateId : null,
        status: row.status === "skipped" ? "skipped" : "failed",
        reason: (row.reason ?? "error") as RunProblems["items"][number]["reason"],
      };
    }),
  };
}
