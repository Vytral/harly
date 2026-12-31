import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, notInArray, or, sql } from "drizzle-orm";

import { applications, db, workflowRuns } from "@harly/db";

import { stageEnteredAtSql } from "@/features/pipeline/sla-sql";

import type { JsonValue } from "./definition/schema-v2";
import { CHAIN_WINDOW_MS, MAX_CHAIN_RUNS, REFUSED_RUN_CODES } from "./refusals";
import { reserveRunAdmissionPolicy, type RunAdmissionReservation } from "./runtime/operational-policy";
import type { WorkflowEvent } from "./schema";
import type { ReentryPolicy } from "./time/config";
import { logTriggerSkips } from "./trigger-log";

/** Stops a run whose moment passed: the record it was about moved on. */
export const OCCURRENCE_GONE = "OCCURRENCE_GONE";

/** In the definition snapshot: the run whose first start is already charged. */
export const ADMITTED_RUN = "admittedRunId";

export type RunnableWorkflow = {
  id: string;
  name: string;
  description: string | null;
  trigger: unknown;
  conditions: unknown;
  actions: unknown;
  createdById: string | null;
  definitionVersion: number;
  maxRunsPerMinute: number;
  maxExternalActionsPerMinute: number;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownSeconds: number;
  circuitOpenUntil: Date | null;
  engineVersion: number;
  reentryPolicy: ReentryPolicy | null;
};

export type TriggeredRun = {
  workspaceId: string;
  workflow: RunnableWorkflow;
  /** Null only for a legacy v1 workflow. */
  version: { id: string; entryNodeId: string } | null;
  triggerEvent: WorkflowEvent;
  payload: Record<string, unknown>;
  context?: JsonValue;
  sourceEventId: string | null;
  applicationId: string | null;
  candidateId: string | null;
  parent?: { runId: string; rootRunId: string; depth: number } | null;
  /** The run a person's act followed: shown, but the chain starts anew. */
  referenceRunId?: string | null;
  /**
   * Charge the per-minute budget now. Without it the due queue charges when it
   * picks the run up.
   */
  admit: boolean;
  now?: Date;
};

export type CreatedRun =
  | { kind: "duplicate" }
  | { kind: "reentry" }
  | { kind: "chain_limit" }
  | { kind: "created"; runId: string; deferUntil: Date | null; admission: RunAdmissionReservation | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (value: string | null) => (value && UUID.test(value) ? value : null);

const notRefused = or(isNull(workflowRuns.error), notInArray(workflowRuns.error, [...REFUSED_RUN_CODES]));

/**
 * The only place a trigger starts a run: the "run again" rule, the run and its
 * admission commit together, so two deliveries or two schedulers can neither
 * start it twice nor charge the budget for what already exists.
 */
export async function createTriggeredRun(database: typeof db, input: TriggeredRun): Promise<CreatedRun> {
  const { workspaceId, workflow } = input;
  const applicationId = uuidOrNull(input.applicationId);
  const candidateId = uuidOrNull(input.candidateId);
  const now = input.now ?? new Date();
  const skip = {
    workflowId: workflow.id,
    triggerEvent: input.triggerEvent,
    applicationId,
    candidateId,
    sourceEventId: input.sourceEventId,
  };
  return database.transaction(async (tx) => {
    const scoped = tx as unknown as typeof db;
    if (workflow.reentryPolicy && applicationId) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${workflow.id}:${applicationId}`}, 0))`,
      );
    }
    // Without a rule the unique index alone settles duplicates.
    // A redelivery must be known before a limit can count against it.
    if (input.sourceEventId && (workflow.reentryPolicy || input.parent)) {
      const [existing] = await tx
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.workspaceId, workspaceId),
            eq(workflowRuns.workflowId, workflow.id),
            eq(workflowRuns.sourceEventId, input.sourceEventId),
          ),
        )
        .limit(1);
      if (existing) return { kind: "duplicate" } as const;
    }
    // Automations that start each other grow with every step: count the whole
    // chain, one dispatcher at a time.
    if (input.parent) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chain:${input.parent.rootRunId}`}, 0))`);
      const [chain] = await tx
        .select({ runs: sql<number>`count(*)::int` })
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.workspaceId, workspaceId),
            or(eq(workflowRuns.rootRunId, input.parent.rootRunId), eq(workflowRuns.id, input.parent.rootRunId)),
            gt(workflowRuns.startedAt, new Date(now.getTime() - CHAIN_WINDOW_MS)),
            notRefused,
          ),
        );
      if (chain!.runs >= MAX_CHAIN_RUNS) return { kind: "chain_limit" } as const;
    }
    if (
      workflow.reentryPolicy &&
      applicationId &&
      (await alreadyRan(scoped, workspaceId, workflow.id, applicationId, workflow.reentryPolicy, now))
    ) {
      await logTriggerSkips(scoped, workspaceId, [{ ...skip, reason: "reentry" }], now);
      return { kind: "reentry" } as const;
    }

    const runId = randomUUID();
    const [run] = await tx
      .insert(workflowRuns)
      .values({
        id: runId,
        workspaceId,
        workflowId: workflow.id,
        triggerEvent: input.triggerEvent,
        triggerPayload: input.payload,
        applicationId,
        candidateId,
        definitionVersion: workflow.definitionVersion,
        definitionSnapshot: {
          name: workflow.name,
          description: workflow.description,
          trigger: workflow.trigger,
          conditions: workflow.conditions,
          actions: workflow.actions,
          createdById: workflow.createdById,
          maxRunsPerMinute: workflow.maxRunsPerMinute,
          maxExternalActionsPerMinute: workflow.maxExternalActionsPerMinute,
          circuitBreakerThreshold: workflow.circuitBreakerThreshold,
          circuitBreakerCooldownSeconds: workflow.circuitBreakerCooldownSeconds,
          circuitOpenUntil: workflow.circuitOpenUntil,
          // Charged below. It names this run, so a copy for a retry or replay
          // is not taken as paid.
          ...(input.admit ? { [ADMITTED_RUN]: runId } : {}),
        },
        sourceEventId: input.sourceEventId,
        status: "running",
        ...(workflow.engineVersion === 2 && input.version
          ? {
              engineVersion: 2,
              versionId: input.version.id,
              logicalStatus: "queued",
              cursorNodeId: input.version.entryNodeId,
              contextSnapshot: input.context,
            }
          : {}),
        parentRunId: input.parent?.runId ?? input.referenceRunId ?? null,
        rootRunId: input.parent?.rootRunId ?? runId,
        lineageDepth: input.parent ? input.parent.depth + 1 : 0,
        ...(input.now ? { startedAt: input.now, nextAttemptAt: input.now } : { nextAttemptAt: sql`clock_timestamp()` }),
      })
      .onConflictDoNothing()
      .returning({ id: workflowRuns.id });
    if (!run) return { kind: "duplicate" } as const;
    if (!input.admit) return { kind: "created", runId, deferUntil: null, admission: null } as const;

    const admission = await reserveRunAdmissionPolicy({
      workspaceId,
      workflowId: workflow.id,
      maxRunsPerMinute: workflow.maxRunsPerMinute,
      circuitOpenUntil: workflow.circuitOpenUntil,
      database: scoped,
    });
    const deferUntil = admission.ok ? null : admission.deferUntil;
    if (deferUntil) {
      await tx
        .update(workflowRuns)
        .set({ nextAttemptAt: deferUntil, definitionSnapshot: sql`${workflowRuns.definitionSnapshot} - ${ADMITTED_RUN}::text` })
        .where(eq(workflowRuns.id, runId));
      await logTriggerSkips(scoped, workspaceId, [{ ...skip, reason: "deferred_quota" }], now);
    }
    return { kind: "created", runId, deferUntil, admission } as const;
  });
}

/** Whether the "run again" rule of the workflow closes this application. */
export async function alreadyRan(
  database: typeof db,
  workspaceId: string,
  workflowId: string,
  applicationId: string,
  policy: ReentryPolicy,
  now: Date,
): Promise<boolean> {
  const since =
    policy.mode === "cooldown"
      ? gt(workflowRuns.startedAt, new Date(now.getTime() - (policy.days ?? 1) * 86_400_000))
      : policy.mode === "stage"
        ? sql`${workflowRuns.startedAt} >= (select ${stageEnteredAtSql()} from ${applications} where ${applications.id} = ${applicationId} and ${applications.workspaceId} = ${workspaceId})`
        : undefined;
  const [run] = await database
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.applicationId, applicationId),
        sql`${workflowRuns.error} is distinct from ${OCCURRENCE_GONE}`,
        notRefused,
        since,
      ),
    )
    .limit(1);
  return Boolean(run);
}
