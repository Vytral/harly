import "server-only";

import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  db,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
  workflowRunSteps,
  type WorkflowRun,
} from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";

import { compileGraph, type CompiledPlan } from "../definition/compile";
import { retriedMarker } from "../legacy-expiry";
import { occurrenceStillHolds } from "../time/occurrence";
import { assertAutomationsManage } from "./access";
import { CHAIN_RUN_LIMIT, PARENT_RUN_MISSING } from "../refusals";
import { errorCode } from "./error-text";
import { planRetry, type PastStep } from "./retry-plan";
import { resolveRunSubjects, type ResolvedSubject } from "./subjects";
import { BULK_RETRY_LIMIT, type RetryMode, type RetryRefusal } from "./types";

/** A retry run is named after the run it retries, so there is only ever one. */
export const retryEventId = (runId: string) => `retry:${runId}`;

export class RetryRefused extends ApiError {
  constructor(
    readonly reason: RetryRefusal,
    message: string,
  ) {
    super("conflict", message);
  }
}

export async function retryRefused(reason: RetryRefusal): Promise<RetryRefused> {
  const t = await getTranslations("features.automations.activity");
  return new RetryRefused(reason, t(`refusal.${reason}`));
}

type Definition = typeof workflowDefinitions.$inferSelect;
type Version = typeof workflowDefinitionVersions.$inferSelect;
type Execution = typeof workflowNodeExecutions.$inferSelect;

type Ready = {
  ok: true;
  subject: ResolvedSubject;
  definition: Definition;
  executions: Execution[];
  /** Only for the current version. */
  version?: Version;
  plan?: CompiledPlan;
  reuse?: string[];
};
export type RetryCheck = Ready | { ok: false; reason: RetryRefusal };

const refuse = (reason: RetryRefusal) => ({ ok: false, reason }) as const;

export const isFailed = (run: WorkflowRun) =>
  run.engineVersion === 2
    ? run.logicalStatus === "failed"
    : run.status === "failed" || run.status === "dead_letter";

export async function hasBeenRetried(database: typeof db, run: WorkflowRun): Promise<string | null> {
  const [row] = await database
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, run.workspaceId), eq(workflowRuns.replayOfRunId, run.id)))
    .orderBy(desc(workflowRuns.startedAt))
    .limit(1);
  return row?.id ?? null;
}

function compiled(version: Version | undefined): CompiledPlan | null {
  if (!version) return null;
  const result = compileGraph(version.graph);
  return result.ok ? result.plan : null;
}

/** What stands in the way of acting on a run again, whatever the way. */
export async function checkRunAgain(
  database: typeof db,
  actor: WorkspaceSearchActor,
  run: WorkflowRun,
  /** A replay of a run that did not fail may be asked for more than once. */
  { once = true }: { once?: boolean } = {},
): Promise<RetryCheck> {
  const subject = (await resolveRunSubjects(actor, [run], database)).get(run.id)!;
  if (subject.subject.kind === "restricted") return refuse("outsideAccess");
  if (subject.subject.kind === "removed") return refuse("recordGone");
  const executions = await database
    .select()
    .from(workflowNodeExecutions)
    .where(and(eq(workflowNodeExecutions.workspaceId, run.workspaceId), eq(workflowNodeExecutions.runId, run.id)))
    .orderBy(asc(workflowNodeExecutions.createdAt));
  if (run.logicalStatus === "uncertain" || executions.some((step) => step.status === "uncertain")) {
    return refuse("uncertain");
  }
  if (once && (await hasBeenRetried(database, run))) return refuse("alreadyRetried");
  const [definition] = await database
    .select()
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.workspaceId, run.workspaceId), eq(workflowDefinitions.id, run.workflowId)))
    .limit(1);
  if (!definition || definition.deletedAt) return refuse("workflowDeleted");
  // A time run that did nothing yet has no reason left once its moment passed.
  if (!executions.some((step) => step.status === "succeeded") && !(await occurrenceStillHolds(database, run))) {
    return refuse("occurrenceGone");
  }
  return { ok: true, subject, definition, executions };
}

export async function checkRetry(
  database: typeof db,
  actor: WorkspaceSearchActor,
  run: WorkflowRun,
  mode: RetryMode,
): Promise<RetryCheck> {
  if (run.logicalStatus !== "uncertain" && !isFailed(run)) return refuse("notFailed");
  // It never started: there is no step to run again.
  if (run.error === CHAIN_RUN_LIMIT || run.error === PARENT_RUN_MISSING) return refuse("notRetryable");
  const check = await checkRunAgain(database, actor, run);
  if (!check.ok) return check;

  if (mode === "same") {
    // The stored data still points at the record that was merged away.
    if (check.subject.merged) return refuse("recordMerged");
    if (run.engineVersion === 2 && !check.executions.some((step) => step.status === "failed" && step.retryable)) {
      return refuse("notRetryable");
    }
    return check;
  }

  const { definition } = check;
  if (run.engineVersion !== 2 || !run.versionId) return refuse("legacy");
  if (!definition.enabled || definition.status !== "published" || !definition.publishedVersionId) {
    return refuse("workflowOff");
  }
  const versions = await database
    .select()
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.workspaceId, run.workspaceId),
        eq(workflowDefinitionVersions.workflowId, run.workflowId),
        inArray(workflowDefinitionVersions.id, [run.versionId, definition.publishedVersionId]),
      ),
    );
  const version = versions.find((row) => row.id === definition.publishedVersionId);
  const before = compiled(versions.find((row) => row.id === run.versionId));
  const after = compiled(version);
  if (!version || !before || !after) return refuse("legacy");
  if (version.triggerEvent !== run.triggerEvent) return refuse("triggerChanged");
  const planned = planRetry({
    before,
    after,
    target: run.cursorNodeId,
    steps: check.executions as PastStep[],
  });
  if (!planned.ok) return planned;
  return { ...check, version, plan: after, reuse: planned.reuse };
}

/** Every retry takes this lock first, so two of them never both see a failed run. */
export async function lockRun(database: typeof db, workspaceId: string, runId: string): Promise<WorkflowRun> {
  const [run] = await database
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.id, runId)))
    .for("update");
  if (!run) {
    const t = await getTranslations("server.automations.data");
    throw ApiError.notFound(t("runNotFound"));
  }
  return run;
}

/** Ids in stored data that still name a merged candidate. */
function retarget<T>(value: T, merged: ResolvedSubject["merged"]): T {
  if (!merged || value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value).replaceAll(`"${merged.from}"`, `"${merged.to}"`)) as T;
}

type RetryInput = {
  runId: string;
  /** Bulk retries start apart from each other. */
  delayMs?: number;
  database?: typeof db;
};

const due = (delayMs = 0) => sql`clock_timestamp() + make_interval(secs => ${delayMs / 1000})`;

/** The same run again, from the step that failed, on the version it ran. */
export async function retryRun(actor: WorkspaceSearchActor, input: RetryInput): Promise<WorkflowRun> {
  assertAutomationsManage(actor);
  assertNotDemo();
  const database = input.database ?? db;
  return database.transaction(async (tx) => {
    const scoped = tx as unknown as typeof db;
    const run = await lockRun(scoped, actor.workspaceId, input.runId);
    const check = await checkRetry(scoped, actor, run, "same");
    if (!check.ok) throw await retryRefused(check.reason);
    const reset = {
      status: "running" as const,
      cancelRequestedAt: null,
      cancelledAt: null,
      deadLetteredAt: null,
      finishedAt: null,
      lockedAt: null,
      lockedBy: null,
      heartbeatAt: null,
      error: null,
      // It needs attention again if it fails again.
      acknowledgedAt: null,
      acknowledgedById: null,
      updatedAt: new Date(),
    };
    const failed = check.executions
      .filter((step) => step.status === "failed" && step.retryable)
      .sort((a, b) => (b.finishedAt?.getTime() ?? 0) - (a.finishedAt?.getTime() ?? 0))[0];
    const [row] = await tx
      .update(workflowRuns)
      .set(
        run.engineVersion === 2
          ? {
              ...reset,
              logicalStatus: "queued",
              retryNodeId: failed!.nodeId,
              leaseUntil: null,
              nextAttemptAt: due(input.delayMs),
            }
          : // A person's decision: the age limit counts from here.
            { ...reset, retryNodeId: retriedMarker(), nextAttemptAt: due(input.delayMs) },
      )
      .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), eq(workflowRuns.id, run.id)))
      .returning();
    return row!;
  });
}

/**
 * A new run on the published version, starting where the failed one stopped.
 * Steps that are unchanged are carried over, not run again.
 */
export async function retryRunWithCurrentVersion(
  actor: WorkspaceSearchActor,
  input: RetryInput,
): Promise<WorkflowRun> {
  assertAutomationsManage(actor);
  assertNotDemo();
  const database = input.database ?? db;
  return database.transaction(async (tx) => {
    const scoped = tx as unknown as typeof db;
    const source = await lockRun(scoped, actor.workspaceId, input.runId);
    const check = await checkRetry(scoped, actor, source, "current");
    if (!check.ok) throw await retryRefused(check.reason);
    const { definition, subject } = check;
    const version = check.version!;
    const plan = check.plan!;
    const id = randomUUID();
    const [run] = await tx
      .insert(workflowRuns)
      .values({
        id,
        workspaceId: source.workspaceId,
        workflowId: source.workflowId,
        triggerEvent: source.triggerEvent,
        triggerPayload: retarget(source.triggerPayload, subject.merged),
        conditionResult: source.conditionResult,
        applicationId: subject.applicationId,
        candidateId: subject.candidateId,
        definitionVersion: definition.definitionVersion,
        definitionSnapshot: {
          name: definition.name,
          description: definition.description,
          trigger: definition.trigger,
          conditions: definition.conditions,
          actions: definition.actions,
          createdById: definition.createdById,
          maxRunsPerMinute: definition.maxRunsPerMinute,
          maxExternalActionsPerMinute: definition.maxExternalActionsPerMinute,
          circuitBreakerThreshold: definition.circuitBreakerThreshold,
          circuitBreakerCooldownSeconds: definition.circuitBreakerCooldownSeconds,
          circuitOpenUntil: definition.circuitOpenUntil,
        },
        status: "running",
        engineVersion: 2,
        versionId: version.id,
        logicalStatus: "queued",
        cursorNodeId: plan.entryNodeId,
        contextSnapshot: retarget(source.contextSnapshot ?? source.triggerPayload, subject.merged),
        sourceEventId: retryEventId(source.id),
        replayOfRunId: source.id,
        parentRunId: source.parentRunId,
        rootRunId: source.rootRunId ?? source.id,
        lineageDepth: source.lineageDepth,
        nextAttemptAt: due(input.delayMs),
      })
      .onConflictDoNothing()
      .returning();
    if (!run) throw await retryRefused("alreadyRetried");

    const reuse = new Set(check.reuse);
    const carried = check.executions.filter((step) => reuse.has(step.nodeId));
    for (const step of carried) {
      const [execution] = await tx
        .insert(workflowNodeExecutions)
        .values({
          workspaceId: run.workspaceId,
          runId: run.id,
          nodeId: step.nodeId,
          status: step.status,
          inputSnapshot: retarget(step.inputSnapshot, subject.merged),
          output: retarget(step.output, subject.merged),
          resolvedPort: step.resolvedPort,
          errorCode: errorCode(step.errorCode),
          effectKey: `workflow:${run.id}:node:${step.nodeId}`,
          startedAt: step.startedAt,
          finishedAt: step.finishedAt,
          createdAt: step.createdAt,
        })
        .returning({ id: workflowNodeExecutions.id });
      await tx.insert(workflowNodeAttempts).values({
        workspaceId: run.workspaceId,
        executionId: execution!.id,
        attemptNo: 1,
        fenceToken: 1,
        status: step.status === "failed" ? "failed" : "succeeded",
        errorCode: errorCode(step.errorCode),
        startedAt: step.startedAt ?? step.createdAt,
        finishedAt: step.finishedAt ?? step.createdAt,
      });
    }

    // The retry is how the failure was dealt with.
    await tx
      .update(workflowRuns)
      .set({ acknowledgedAt: new Date(), acknowledgedById: actor.userId, updatedAt: new Date() })
      .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), eq(workflowRuns.id, source.id)));
    return run;
  });
}

export type BulkRetryItem = {
  runId: string;
  status: "done" | "skipped" | "failed";
  reason?: string;
  newRunId?: string;
};

/** Each run goes through the single-run function on its own. */
export async function bulkRetry(
  actor: WorkspaceSearchActor,
  input: { runIds: string[]; mode: RetryMode; database?: typeof db },
): Promise<BulkRetryItem[]> {
  assertAutomationsManage(actor);
  const runIds = [...new Set(input.runIds)];
  const t = await getTranslations("features.automations.activity");
  if (runIds.length === 0 || runIds.length > BULK_RETRY_LIMIT) {
    throw ApiError.badRequest(t("bulkLimit", { count: BULK_RETRY_LIMIT }));
  }
  const retry = input.mode === "current" ? retryRunWithCurrentVersion : retryRun;
  const items: BulkRetryItem[] = [];
  for (const runId of runIds) {
    try {
      const run = await retry(actor, { runId, delayMs: items.length * 1_000, database: input.database });
      items.push({ runId, status: "done", newRunId: run.id });
    } catch (error) {
      items.push(
        error instanceof ApiError
          ? { runId, status: "skipped", reason: error.message }
          : { runId, status: "failed", reason: t("bulkItemFailed") },
      );
    }
  }
  return items;
}

/** Whether replaying from a step would do something a second time. */
export async function replayWouldRepeat(
  database: typeof db,
  run: WorkflowRun,
  input: { stepIndex: number; plan?: CompiledPlan; target?: string; executions: Execution[] },
): Promise<boolean> {
  if (run.engineVersion === 2) {
    const plan = input.plan!;
    const ahead = new Set<string>([input.target!]);
    for (const id of ahead) for (const next of Object.values(plan.ports[id] ?? {})) ahead.add(next);
    return input.executions.some(
      (step) => step.status === "succeeded" && ahead.has(step.nodeId) && plan.nodesById[step.nodeId]?.type === "action",
    );
  }
  const rows = await database
    .select({ stepIndex: workflowRunSteps.stepIndex })
    .from(workflowRunSteps)
    .where(
      and(
        eq(workflowRunSteps.workspaceId, run.workspaceId),
        eq(workflowRunSteps.runId, run.id),
        eq(workflowRunSteps.status, "succeeded"),
      ),
    );
  return rows.some((row) => (row.stepIndex ?? 0) >= input.stepIndex);
}
