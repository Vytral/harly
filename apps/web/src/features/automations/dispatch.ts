import "server-only";

import { randomUUID } from "node:crypto";
import { after } from "next/server";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";

import {
  db,
  domainEventOutbox,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRuns,
} from "@harly/db";

import { createLogger } from "@/lib/logger";
import { CAUSED_BY_PERSON } from "@/server/events/emit";
import type { DomainEventName } from "@/server/events/registry";

import { TRIGGER_ENTRIES } from "./catalog/generated/triggers";

import { isWorkflowEvent, WORKFLOW_EVENTS, type WorkflowEvent } from "./schema";
import { runWorkflow } from "./engine";
import { resumeWorkflowEventWaits, runWorkflowV2 } from "./runtime/worker";
import { jsonValueSchema, workflowGraphV2Schema } from "./definition/schema-v2";
import { mismatchedFilterKey } from "./conditions";
import { AUTOMATIONS_ENABLED, legacyWorkflowDispatchDisabled } from "./status";
import { findDueWorkflowRuns } from "./runtime/due-runs";
import { expireLegacyRuns } from "./legacy-expiry";
import { createTriggeredRun, type RunnableWorkflow } from "./create-run";
import { targetFromTrigger } from "./catalog/support/runtime";
import { dueEvents, failureNote } from "@/server/events/queue";
import {
  cannotEverWork,
  CHAIN_RUN_LIMIT,
  CHAIN_WINDOW_MS,
  deeperThan,
  EVENT_PAYLOAD_UNREADABLE,
  MAX_EVENT_DEPTH,
  PARENT_RUN_MISSING,
  PARENT_RUN_WAIT_MS,
} from "./refusals";
import { logTriggerSkips, type TriggerSkip } from "./trigger-log";
import { reserveRunAdmissionPolicy, workspaceAutomationsEnabled } from "./runtime/operational-policy";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { keepAlive } from "@harly/db/background";

const log = createLogger("automations");

/**
 * Workflow trigger dispatch (§2.3). Called from emitWebhookEvent on EVERY
 * emitted domain event: finds enabled workflows whose `triggerEvent` matches
 * and whose `trigger.filter` passes against the payload, inserts a
 * `workflow_runs` row (legacy status='running'; v2 logicalStatus='queued'),
 * and kicks off execution best-effort (decision D3 — same pattern as
 * notifyChatEvent).
 *
 * The run row is inserted BEFORE execution is launched, so a crashed process
 * leaves a reclaimable 'running' row (trade-off T3 — the cron reclaims these).
 *
 * Anti-loop (FASE 2.4): when an action of a running workflow emits an event
 * that would re-trigger the same workflow, we skip it. We detect this by
 * looking for a recent 'running' run of the same workflow started within the
 * last 30 seconds — a tight window that catches direct re-entrance without
 * blocking legitimate independent runs. If the check itself fails (e.g. DB
 * blip), dispatch fails closed: no new run is created and the caller gets
 * false so the durable outbox can retry instead of running blind.
 */

const ANTI_LOOP_WINDOW_MS = 30_000;
/** Recent runs compared by the anti-loop check, enough for a bulk action. */
const ANTI_LOOP_MAX_RUNS = 200;
const WORKFLOW_RETRY_DELAY_MS = 60_000;
const MAX_LINEAGE_DEPTH = 12;
/** Run error of a published graph this release cannot read; the timeline translates it. */
export const UNREADABLE_DEFINITION_CODE = "WORKFLOW_DEFINITION_UNREADABLE";

function scheduleWorkflowRun(
  runId: string,
  meta: Record<string, unknown>,
  engineVersion: number,
  database: typeof db = db,
) {
  const task = () => {
    keepAlive((
      engineVersion === 2
        ? runWorkflowV2(runId, { database })
        : runWorkflow(runId)
    ).catch((error) => {
      log.error(error, "[automations] runWorkflow failed", meta);
    }), "automation run");
  };
  try {
    after(task);
  } catch {
    // Outside a request there is no `after`; the task keeps itself alive.
    task();
  }
}

export type WorkflowDispatchOptions = {
  /** Durable domain-event identity. Duplicate deliveries become no-ops. */
  sourceEventId?: string;
  /** Monotonic outbox identity, used to order event-wait registration. */
  sourceEventSequence?: number;
  /** When the event happened; read from the outbox when omitted. */
  occurredAt?: Date;
  parentRunId?: string | null;
  /** Explicit database boundary for worker-originated domain events. */
  database?: typeof db;
};

export async function dispatchWorkflowEvent(
  workspaceId: string,
  event: DomainEventName,
  data: Record<string, unknown>,
  options: WorkflowDispatchOptions = {},
): Promise<boolean> {
  assertNotDemo();
  const database = options.database ?? db;
  if (!AUTOMATIONS_ENABLED) return true;

  // Only a subset of domain events are valid workflow triggers.
  if (!isWorkflowEvent(event)) return true;

  const triggerEvent = event as WorkflowEvent;

  let sourceEventSequence = options.sourceEventSequence;
  let occurredAt = options.occurredAt;
  let causedByPerson = data[CAUSED_BY_PERSON] === true;
  if (options.sourceEventId && (sourceEventSequence === undefined || !occurredAt)) {
    try {
      const [source] = await database
        .select({ id: domainEventOutbox.id, createdAt: domainEventOutbox.createdAt, payload: domainEventOutbox.payload })
        .from(domainEventOutbox)
        .where(
          and(
            eq(domainEventOutbox.workspaceId, workspaceId),
            eq(domainEventOutbox.eventId, options.sourceEventId),
          ),
        )
        .limit(1);
      if (typeof source?.id === "number") sourceEventSequence = source.id;
      occurredAt ??= source?.createdAt;
      causedByPerson ||= (source?.payload as Record<string, unknown> | undefined)?.[CAUSED_BY_PERSON] === true;
    } catch {
      // The durable scheduler will scan the outbox for event waits even when
      // this best-effort fast-path lookup is unavailable.
    }
  }

  // What somebody does on purpose starts a new chain: the run it followed, if
  // any, is kept only to show where it came from.
  const raised = TRIGGER_ENTRIES.get(triggerEvent)?.raised;
  const personAct = raised === "by-person" && (!options.parentRunId || causedByPerson);
  const chainRunId = personAct ? null : options.parentRunId;

  const parentLineage = chainRunId
    ? await loadParentLineage(
        workspaceId,
        chainRunId,
        database,
      )
    : null;
  // The parent may still be committing: wait for it, but not for ever. A run
  // removed by retention or erasure never comes back.
  const orphaned = Boolean(chainRunId) && !parentLineage;
  if (orphaned) {
    const waiting = !occurredAt || Date.now() - occurredAt.getTime() < PARENT_RUN_WAIT_MS;
    log[waiting ? "warn" : "error"](
      { workspaceId, parentRunId: chainRunId, event },
      waiting
        ? "[automations] the parent run of an event is not there yet"
        : "[automations] the parent run of an event is gone; no automation starts from it",
    );
    if (waiting) return false;
  }

  const unreadable = deeperThan(data, MAX_EVENT_DEPTH);
  if (unreadable) {
    log.error({ workspaceId, event }, "[automations] the data of an event is nested too deeply to process");
  }

  // Event waits are resolved before creating new trigger runs. Each waiter
  // has its own durable fence; a matching event never mutates it directly.
  if (!unreadable && (!parentLineage || parentLineage.depth < MAX_LINEAGE_DEPTH)) {
    await resumeWorkflowEventWaits(
      {
        workspaceId,
        eventName: triggerEvent,
        payload: data,
        eventSequence: sourceEventSequence,
      },
      database,
    );
  }

  // Paused for the whole workspace: what happens meanwhile is not kept to run
  // later, all at once. A pause that arrives after this check leaves a run
  // waiting, which resuming closes. Asked before the workflows are read: a
  // resume in between then shows in when they started listening.
  let paused: boolean;
  try {
    paused = !(await workspaceAutomationsEnabled(workspaceId, database));
  } catch (error) {
    log.error(error, "[automations] pause check failed; deferring dispatch", { workspaceId, event });
    return false;
  }

  let workflows: Array<
    RunnableWorkflow & {
      publishedVersionId: string | null;
      publishedAt: Date | null;
      createdAt: Date;
      timeActivatedAt: Date | null;
      firstPublishedAt: string | null;
    }
  >;
  try {
    workflows = await database
      .select({
        id: workflowDefinitions.id,
        trigger: workflowDefinitions.trigger,
        definitionVersion: workflowDefinitions.definitionVersion,
        name: workflowDefinitions.name,
        description: workflowDefinitions.description,
        conditions: workflowDefinitions.conditions,
        actions: workflowDefinitions.actions,
        createdById: workflowDefinitions.createdById,
        maxRunsPerMinute: workflowDefinitions.maxRunsPerMinute,
        maxExternalActionsPerMinute:
          workflowDefinitions.maxExternalActionsPerMinute,
        circuitBreakerThreshold: workflowDefinitions.circuitBreakerThreshold,
        circuitBreakerCooldownSeconds:
          workflowDefinitions.circuitBreakerCooldownSeconds,
        circuitOpenUntil: workflowDefinitions.circuitOpenUntil,
        engineVersion: workflowDefinitions.engineVersion,
        publishedVersionId: workflowDefinitions.publishedVersionId,
        publishedAt: workflowDefinitions.publishedAt,
        createdAt: workflowDefinitions.createdAt,
        timeActivatedAt: workflowDefinitions.timeActivatedAt,
        firstPublishedAt: sql<string | null>`(select min(v."published_at") from "workflow_definition_versions" v where v."workflow_id" = "workflow_definitions"."id")`,
        reentryPolicy: workflowDefinitions.reentryPolicy,
      })
      .from(workflowDefinitions)
      .where(
        and(
          eq(workflowDefinitions.workspaceId, workspaceId),
          eq(workflowDefinitions.enabled, true),
          eq(workflowDefinitions.status, "published"),
          eq(workflowDefinitions.triggerEvent, triggerEvent),
          isNull(workflowDefinitions.deletedAt),
        ),
      );
  } catch (error) {
    log.error(error, "[automations] dispatch lookup failed", {
      workspaceId,
      event,
    });
    return false;
  }

  // A workflow never acts on what happened before it started listening, so
  // publishing does not replay events still waiting in the outbox. One published
  // before 0.7.0 has no activation date: it has listened since its first version.
  let tooEarly: typeof workflows = [];
  if (occurredAt) {
    const listening = (workflow: (typeof workflows)[number]) =>
      occurredAt >=
      (workflow.timeActivatedAt ??
        (workflow.firstPublishedAt ? new Date(workflow.firstPublishedAt) : workflow.publishedAt ?? workflow.createdAt));
    tooEarly = workflows.filter((workflow) => !listening(workflow));
    workflows = workflows.filter(listening);
  }
  if (tooEarly.length > 0) await logBeforeActivation(database, workspaceId, triggerEvent, data, tooEarly, options.sourceEventId);
  if (workflows.length === 0) return true;

  const skips: TriggerSkip[] = [];
  const target = targetFromTrigger(data);
  const skipped = (
    workflowId: string,
    reason: TriggerSkip["reason"],
    records = target,
    filterKey?: string,
  ) => {
    skips.push({
      workflowId,
      triggerEvent,
      reason,
      applicationId: records.applicationId,
      candidateId: records.candidateId,
      filterKey,
      sourceEventId: options.sourceEventId ?? null,
    });
  };
  /** Explains, never decides: a failed note does not fail the event. */
  const flushSkips = async () => {
    try {
      await logTriggerSkips(database, workspaceId, skips.splice(0));
    } catch (error) {
      log.warn({ error, workspaceId, event }, "[automations] trigger log write failed");
    }
  };

  if (!paused && parentLineage && parentLineage.depth >= MAX_LINEAGE_DEPTH) {
    log.warn(
      { workspaceId, parentRunId: chainRunId, event },
      "[automations] lineage depth budget exhausted; event chain stopped",
    );
    for (const workflow of workflows) skipped(workflow.id, "depth_limit");
    await flushSkips();
    return true;
  }

  const entry = TRIGGER_ENTRIES.get(triggerEvent);
  let payload = data;
  let matchData = data;
  // Workflows that are already part of the chain behind this event.
  let ancestors: ReadonlySet<string> = new Set();
  try {
    if (entry?.context) {
      const found = await entry.context({ workspaceId, payload: data, database });
      payload = { ...data, ...found.payload };
      matchData = { ...payload, ...found.match };
    }
    if ((entry?.noSelfTrigger || raised !== "during-run") && chainRunId) {
      ancestors = await loadChainWorkflowIds(workspaceId, chainRunId, database);
    }
  } catch (error) {
    // Nothing is kept of an event during a pause, noted or not.
    if (paused) return true;
    log.error(error, "[automations] trigger lookup failed; deferring dispatch", {
      workspaceId,
      event,
    });
    return false;
  }
  const records = targetFromTrigger(payload);
  const sourceEventId =
    options.sourceEventId ??
    (typeof data.eventId === "string" && data.eventId.length > 0
      ? data.eventId
      : null);

  if (paused) {
    for (const workflow of workflows) {
      const filter = (workflow.trigger as { filter?: Record<string, unknown> } | null)?.filter;
      if (mismatchedFilterKey(filter, matchData) === null) skipped(workflow.id, "workspace_paused", records);
    }
    await flushSkips();
    return true;
  }

  /** Says on the automation's history that this event cannot be processed. */
  const refuseEvent = (workflow: (typeof workflows)[number]) =>
    recordRefusedRun(database, {
      workspaceId,
      workflow,
      versionId: null,
      triggerEvent,
      payload: idsOf(records),
      records,
      sourceEventId,
      error: EVENT_PAYLOAD_UNREADABLE,
    });

  for (const workflow of workflows) {
    const trigger = workflow.trigger as {
      filter?: Record<string, unknown>;
    } | null;
    // Cheap filter check BEFORE creating the run row — avoid noise for
    // workflows scoped to a specific job/stage that this event doesn't match.
    const mismatch = mismatchedFilterKey(trigger?.filter, matchData);
    if (mismatch !== null) {
      skipped(workflow.id, "filter_mismatch", records, mismatch);
      continue;
    }
    if (ancestors.has(workflow.id)) {
      skipped(workflow.id, "loop_guard", records);
      log.warn(
        { workspaceId, workflowId: workflow.id, event },
        "[automations] anti-loop: the workflow caused this event itself",
      );
      continue;
    }

    // Without the parent the chain cannot be traced, so nothing starts from
    // the event. Each automation that would have says so in its history.
    if (orphaned) {
      try {
        await recordRefusedRun(database, {
          workspaceId,
          workflow,
          versionId: null,
          triggerEvent,
          payload: idsOf(records),
          records,
          sourceEventId,
          error: PARENT_RUN_MISSING,
          chain: { parentRunId: chainRunId!, rootRunId: null },
        });
      } catch (error) {
        log.error(error, "[automations] refused run could not be recorded", { workspaceId, workflowId: workflow.id });
        return false;
      }
      continue;
    }

    if (unreadable) {
      try {
        await refuseEvent(workflow);
      } catch (error) {
        log.error(error, "[automations] refused run could not be recorded", { workspaceId, workflowId: workflow.id });
        return false;
      }
      continue;
    }

    // Once the v2 drain switch is enabled, never create another run for the
    // historical linear runner. Returning false keeps the durable outbox row
    // retryable instead of acknowledging an event that still needs migration
    // or an explicit workflow pause.
    if (workflow.engineVersion !== 2 && legacyWorkflowDispatchDisabled()) {
      log.error(
        new Error("Legacy v1 workflow dispatch blocked by drain mode"),
        "[automations] pause or explicitly operate legacy workflow before enabling v2 drain",
        { workspaceId, workflowId: workflow.id },
      );
      return false;
    }

    // Anti-loop: if this workflow has a very recent running run from the same
    // trigger, skip. This catches the case where an action (e.g. move_stage)
    // emits application.stage_changed which re-triggers the same workflow.
    // Check failures are fail-closed: defer the whole dispatch so the durable
    // outbox retries instead of creating a run while loop detection is blind.
    let reentrant: boolean;
    try {
      // Anything but what a run emits while running is its own occasion, such as
      // each interview a run cancels: one run per event, which the unique index
      // holds, and the chain guard above.
      reentrant = chainRunId
        ? !(raised !== "during-run" && sourceEventId) && await hasChildRun(
            workspaceId,
            workflow.id,
            triggerEvent,
            chainRunId,
            database,
          )
        : await hasRecentRunningRun(
            workspaceId,
            workflow.id,
            triggerEvent,
            payload,
            database,
            entry?.identity,
          );
    } catch (error) {
      log.error(error, "[automations] anti-loop check failed; deferring dispatch", {
        workspaceId,
        workflowId: workflow.id,
        event,
      });
      return false;
    }
    if (reentrant) {
      // A redelivery of an event that already has its run is not a loop.
      const redelivered =
        sourceEventId !== null &&
        (await hasRunForEvent(workspaceId, workflow.id, sourceEventId, database).catch(() => false));
      if (!redelivered) skipped(workflow.id, "loop_guard", records);
      log.warn(
        { workspaceId, workflowId: workflow.id, event },
        "[automations] anti-loop: skipping re-entrant run",
      );
      continue;
    }

    try {
      let v2Version: { id: string; entryNodeId: string } | null = null;
      if (workflow.engineVersion !== 1) {
        const published = workflow.publishedVersionId
          ? (
              await database
                .select({
                  id: workflowDefinitionVersions.id,
                  graph: workflowDefinitionVersions.graph,
                  schemaVersion: workflowDefinitionVersions.schemaVersion,
                  publishedAt: workflowDefinitionVersions.publishedAt,
                })
                .from(workflowDefinitionVersions)
                .where(
                  and(
                    eq(workflowDefinitionVersions.id, workflow.publishedVersionId),
                    eq(workflowDefinitionVersions.workspaceId, workspaceId),
                    eq(workflowDefinitionVersions.workflowId, workflow.id),
                  ),
                )
                .limit(1)
            )[0]
          : undefined;
        const graph =
          workflow.engineVersion === 2 && published?.schemaVersion === 2 && published.publishedAt
            ? workflowGraphV2Schema.safeParse(published.graph)
            : null;
        if (!published || !graph?.success) {
          // Retrying cannot fix it (typically written by a newer release), and
          // would hold the event back from every other workflow. Say so on this
          // workflow's history and carry on.
          await recordRefusedRun(database, {
            workspaceId,
            workflow,
            versionId: published?.id ?? null,
            triggerEvent,
            payload,
            sourceEventId,
            error: UNREADABLE_DEFINITION_CODE,
          });
          log.error(
            new Error("Published workflow definition cannot be read"),
            "[automations] workflow skipped",
            { workspaceId, workflowId: workflow.id, event },
          );
          continue;
        }
        v2Version = { id: published.id, entryNodeId: graph.data.entryNodeId };
      }
      const created = await createTriggeredRun(database, {
        workspaceId,
        workflow,
        version: v2Version,
        triggerEvent,
        payload,
        context: workflow.engineVersion === 2 ? jsonValueSchema.parse(payload) : undefined,
        sourceEventId,
        applicationId: records.applicationId,
        candidateId: records.candidateId,
        referenceRunId: personAct ? options.parentRunId : null,
        parent: parentLineage
          ? { runId: chainRunId!, rootRunId: parentLineage.rootRunId, depth: parentLineage.depth }
          : null,
        admit: true,
      });
      if (created.kind === "chain_limit") {
        log.warn(
          { workspaceId, workflowId: workflow.id, rootRunId: parentLineage!.rootRunId, event },
          "[automations] the chain of runs reached its limit",
        );
        await recordRefusedRun(database, {
          workspaceId,
          workflow,
          versionId: null,
          triggerEvent,
          payload: idsOf(records),
          records,
          sourceEventId,
          error: CHAIN_RUN_LIMIT,
          chain: { parentRunId: chainRunId!, rootRunId: parentLineage!.rootRunId },
        });
        continue;
      }
      if (created.kind !== "created") continue;
      if (created.deferUntil) {
        log.warn(
          {
            workspaceId,
            workflowId: workflow.id,
            event,
            code: created.admission && !created.admission.ok ? created.admission.code : undefined,
            deferUntil: created.deferUntil.toISOString(),
          },
          "[automations] run admission deferred (hard quota)",
        );
        continue;
      }

      // Best-effort execution; the run row is the safety net. A crash here
      // leaves the row 'running' for the cron to reclaim (T3).
      scheduleWorkflowRun(
        created.runId,
        {
          workspaceId,
          workflowId: workflow.id,
          runId: created.runId,
        },
        workflow.engineVersion,
        database,
      );
    } catch (error) {
      log.error(error, "[automations] create run failed", {
        workspaceId,
        workflowId: workflow.id,
        event,
      });
      if (!cannotEverWork(error)) return false;
      try {
        await refuseEvent(workflow);
      } catch (failure) {
        log.error(failure, "[automations] refused run could not be recorded", { workspaceId, workflowId: workflow.id });
        return false;
      }
    }
  }
  await flushSkips();
  return true;
}

/**
 * Notes, for every workflow at once, that an event is older than what each
 * listens from. Explains, never decides: it never fails the event.
 */
async function logBeforeActivation(
  database: typeof db,
  workspaceId: string,
  triggerEvent: WorkflowEvent,
  data: Record<string, unknown>,
  workflows: readonly { id: string }[],
  sourceEventId: string | undefined,
): Promise<void> {
  try {
    // Some events only name their records through the trigger's lookup.
    const found = await TRIGGER_ENTRIES.get(triggerEvent)?.context?.({ workspaceId, payload: data, database });
    const { applicationId, candidateId } = targetFromTrigger({ ...data, ...found?.payload });
    await logTriggerSkips(
      database,
      workspaceId,
      workflows.map((workflow) => ({
        workflowId: workflow.id,
        triggerEvent,
        reason: "before_activation" as const,
        applicationId,
        candidateId,
        sourceEventId: sourceEventId ?? null,
      })),
    );
  } catch (error) {
    log.warn({ error, workspaceId, event: triggerEvent }, "[automations] trigger log write failed");
  }
}

async function hasRunForEvent(
  workspaceId: string,
  workflowId: string,
  sourceEventId: string,
  database: typeof db,
): Promise<boolean> {
  const [run] = await database
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.sourceEventId, sourceEventId),
      ),
    )
    .limit(1);
  return Boolean(run);
}

async function loadParentLineage(
  workspaceId: string,
  parentRunId: string,
  database: typeof db,
): Promise<{ rootRunId: string; depth: number } | null> {
  const [parent] = await database
    .select({
      id: workflowRuns.id,
      rootRunId: workflowRuns.rootRunId,
      depth: workflowRuns.lineageDepth,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        eq(workflowRuns.id, parentRunId),
      ),
    )
    .limit(1);
  if (!parent) return null;
  return {
    rootRunId: parent.rootRunId ?? parent.id,
    depth: parent.depth,
  };
}


const idsOf = (records: { applicationId: string | null; candidateId: string | null }) => ({
  ...(records.applicationId ? { applicationId: records.applicationId } : {}),
  ...(records.candidateId ? { candidateId: records.candidateId } : {}),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (value: string | null | undefined) => (value && UUID.test(value) ? value : null);

/**
 * A run that never starts, kept so its automation shows why. A refused chain is
 * noted once: per missing parent, or per root for the chain limit.
 */
async function recordRefusedRun(
  database: typeof db,
  input: {
    workspaceId: string;
    workflow: { id: string; definitionVersion: number; name: string };
    versionId: string | null;
    triggerEvent: WorkflowEvent;
    payload: Record<string, unknown>;
    records?: { applicationId: string | null; candidateId: string | null };
    sourceEventId: string | null;
    error: string;
    chain?: { parentRunId: string; rootRunId: string | null };
  },
): Promise<void> {
  const { chain } = input;
  if (chain) {
    const [noted] = await database
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.workspaceId, input.workspaceId),
          eq(workflowRuns.workflowId, input.workflow.id),
          eq(workflowRuns.error, input.error),
          input.error === CHAIN_RUN_LIMIT
            ? gt(workflowRuns.startedAt, new Date(Date.now() - CHAIN_WINDOW_MS))
            : undefined,
          chain.rootRunId
            ? eq(workflowRuns.rootRunId, chain.rootRunId)
            : eq(workflowRuns.parentRunId, chain.parentRunId),
        ),
      )
      .limit(1);
    if (noted) return;
  }
  const id = randomUUID();
  await database
    .insert(workflowRuns)
    .values({
      id,
      workspaceId: input.workspaceId,
      workflowId: input.workflow.id,
      triggerEvent: input.triggerEvent,
      triggerPayload: input.payload,
      applicationId: uuidOrNull(input.records?.applicationId),
      candidateId: uuidOrNull(input.records?.candidateId),
      definitionVersion: input.workflow.definitionVersion,
      definitionSnapshot: { name: input.workflow.name },
      sourceEventId: input.sourceEventId,
      status: "failed",
      error: input.error,
      finishedAt: new Date(),
      parentRunId: chain?.parentRunId ?? null,
      rootRunId: chain?.rootRunId ?? id,
      ...(input.versionId
        ? { engineVersion: 2, versionId: input.versionId, logicalStatus: "failed" }
        : {}),
    })
    .onConflictDoNothing();
}

/** The workflows of the runs that led to an event. Depth is bounded by dispatch. */
async function loadChainWorkflowIds(
  workspaceId: string,
  parentRunId: string,
  database: typeof db,
): Promise<Set<string>> {
  const found = new Set<string>();
  let runId: string | null = parentRunId;
  for (let depth = 0; runId && depth <= MAX_LINEAGE_DEPTH; depth += 1) {
    const [run]: { workflowId: string; parentRunId: string | null; rootRunId: string | null }[] = await database
      .select({ workflowId: workflowRuns.workflowId, parentRunId: workflowRuns.parentRunId, rootRunId: workflowRuns.rootRunId })
      .from(workflowRuns)
      .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.id, runId)))
      .limit(1);
    if (!run) break;
    found.add(run.workflowId);
    // A run that starts its own chain only remembers what came before it.
    runId = run.rootRunId === runId ? null : run.parentRunId;
  }
  return found;
}

/** Deterministic loop guard for events emitted by a workflow action. */
async function hasChildRun(
  workspaceId: string,
  workflowId: string,
  triggerEvent: WorkflowEvent,
  parentRunId: string,
  database: typeof db = db,
): Promise<boolean> {
  const [child] = await database
    .select({
      id: workflowRuns.id,
      engineVersion: workflowRuns.engineVersion,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.triggerEvent, triggerEvent),
        eq(workflowRuns.parentRunId, parentRunId),
        // Not a run that only followed it, by somebody's act.
        or(isNull(workflowRuns.rootRunId), ne(workflowRuns.rootRunId, workflowRuns.id)),
      ),
    )
    .limit(1);
  return Boolean(child);
}

/**
 * Reconcile the durable domain-event log into workflow runs. The synchronous
 * event hook is only an accelerator; this consumer is the correctness path
 * after a process crash between committing an event and inserting a run.
 * `workflow_runs(workspace_id, workflow_id, source_event_id)` provides the
 * idempotent boundary when this job overlaps with the fast path.
 */
export async function dispatchWorkflowEventsFromOutbox(
  batchSize = 100,
): Promise<{
  processed: number;
  failed: number;
}> {
  assertNotDemo();
  if (!AUTOMATIONS_ENABLED) return { processed: 0, failed: 0 };

  const rows = await dueEvents(db, {
    where: and(
      isNull(domainEventOutbox.automationsDispatchedAt),
      inArray(domainEventOutbox.eventName, [...WORKFLOW_EVENTS]),
    ),
    attempts: domainEventOutbox.automationAttempts,
    error: domainEventOutbox.automationLastError,
    batchSize,
  });

  let processed = 0;
  let failed = 0;
  for (const row of rows) {
    // One event that throws must not stop the ones behind it.
    const ok = await dispatchWorkflowEvent(
      row.workspaceId,
      row.eventName as DomainEventName,
      row.payload as Record<string, unknown>,
      {
        sourceEventId: row.eventId,
        sourceEventSequence: row.id,
        occurredAt: row.createdAt,
        parentRunId: row.automationParentRunId,
      },
    ).catch((error) => {
      log.error(error, "[automations] dispatch threw", { eventId: row.eventId });
      return false;
    });
    if (!ok) {
      failed += 1;
      await db
        .update(domainEventOutbox)
        .set({
          automationAttempts: row.automationAttempts + 1,
          automationLastError: failureNote("Workflow dispatch failed; will retry", row.automationAttempts + 1),
        })
        .where(eq(domainEventOutbox.id, row.id));
      continue;
    }
    await db
      .update(domainEventOutbox)
      .set({ automationsDispatchedAt: new Date(), automationLastError: null })
      .where(
        and(
          eq(domainEventOutbox.id, row.id),
          isNull(domainEventOutbox.automationsDispatchedAt),
        ),
      );
    processed += 1;
  }
  return { processed, failed };
}

/**
 * Anti-loop detector: true when the same workflow has a 'running' run for this
 * event started within the anti-loop window. The window is tight (30s) so it
 * only catches direct re-entrance, not independent runs minutes apart. Events
 * about different records never count, even when they share a job or candidate.
 *
 * Errors propagate to the caller. Swallowing them would fail open (create a
 * run while blind to loops); the dispatcher fail-closes by deferring outbox
 * acknowledgement instead.
 */
async function hasRecentRunningRun(
  workspaceId: string,
  workflowId: string,
  triggerEvent: WorkflowEvent,
  payload: Record<string, unknown>,
  database: typeof db = db,
  identity: (payload: Record<string, unknown>) => string | null = eventIdentity,
): Promise<boolean> {
  const since = new Date(Date.now() - ANTI_LOOP_WINDOW_MS);
  const recent = await database
    .select({
      id: workflowRuns.id,
      triggerPayload: workflowRuns.triggerPayload,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.triggerEvent, triggerEvent),
        eq(workflowRuns.status, "running"),
        gt(workflowRuns.startedAt, since),
      ),
    )
    .orderBy(desc(workflowRuns.startedAt))
    .limit(ANTI_LOOP_MAX_RUNS);
  if (recent.length === 0) return false;
  const currentIdentity = identity(payload);
  if (!currentIdentity) return false;
  return recent.some(
    (run) =>
      identity((run.triggerPayload ?? {}) as Record<string, unknown>) ===
      currentIdentity,
  );
}

/**
 * The record an event is about: the most specific one it names. Every
 * application event also names its job and candidate, so comparing those would
 * treat two people applying to one job as the same event.
 */
function eventIdentity(value: Record<string, unknown>): string | null {
  for (const key of ["interview", "application", "candidate", "job"]) {
    const nested = value[key];
    const id =
      typeof nested === "object" && nested && "id" in nested
        ? (nested as { id: unknown }).id
        : value[`${key}Id`];
    if (typeof id === "string" && id) return `${key}:${id}`;
  }
  return null;
}

/**
 * Reclaim stalled runs (T3). A 'running' run whose startedAt is older than the
 * threshold either crashed or was orphaned. Mark it failed so it stops
 * blocking the anti-loop detector, then it can be replayed manually.
 *
 * Called by the dedicated automations cron route alongside due-run dispatch.
 */
const STALLED_RUN_THRESHOLD_MS = 5 * 60_000;

export async function reclaimStalledWorkflowRuns(): Promise<{
  reclaimed: number;
  deadLettered: number;
}> {
  assertNotDemo();
  const cutoff = new Date(Date.now() - STALLED_RUN_THRESHOLD_MS);
  const stale = await db
    .select({
      id: workflowRuns.id,
      attemptCount: workflowRuns.attemptCount,
      maxAttempts: workflowRuns.maxAttempts,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.engineVersion, 1),
        eq(workflowRuns.status, "running"),
        lt(workflowRuns.startedAt, cutoff),
        lte(workflowRuns.nextAttemptAt, new Date()),
        // Only a claimed run can stall. One nobody holds is just due, and moving
        // it here would starve it: this sweep runs right before the due queue.
        lt(workflowRuns.lockedAt, cutoff),
      ),
    )
    .limit(100);

  let reclaimed = 0;
  let deadLettered = 0;
  for (const run of stale) {
    const exhausted = run.attemptCount >= run.maxAttempts;
    const [updated] = await db
      .update(workflowRuns)
      .set({
        status: exhausted ? "dead_letter" : "running",
        finishedAt: exhausted ? new Date() : null,
        error: exhausted
          ? "Run exhausted its retry budget after becoming stale."
          : "Run lease expired; queued for retry.",
        nextAttemptAt: exhausted
          ? new Date()
          : new Date(Date.now() + WORKFLOW_RETRY_DELAY_MS),
        lockedAt: null,
        lockedBy: null,
        heartbeatAt: null,
        deadLetteredAt: exhausted ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workflowRuns.engineVersion, 1),
          eq(workflowRuns.id, run.id),
          eq(workflowRuns.status, "running"),
          lt(workflowRuns.lockedAt, cutoff),
          lte(workflowRuns.nextAttemptAt, new Date()),
        ),
      )
      .returning({ id: workflowRuns.id });
    if (!updated) continue;
    reclaimed += 1;
    if (exhausted) deadLettered += 1;
  }

  return { reclaimed, deadLettered };
}

export async function dispatchDueWorkflowRuns(limit = 50): Promise<{
  queued: number;
}> {
  assertNotDemo();
  const expired = await expireLegacyRuns();
  if (expired > 0) log.warn({ expired }, "[automations] ended runs too old to be finished");
  // A failed due-queue read is an infrastructure failure, not an empty
  // queue. Let it reach the cron route so the scheduler records a failed run
  // and alerts can fire instead of silently acknowledging a DB outage.
  const due = await findDueWorkflowRuns(db, limit);
  let queued = 0;
  for (const item of due) {
    // Waiting wakes already held an admission slot when first queued; do not
    // charge the per-minute budget again or a busy tenant cannot resume waits.
    const needsAdmission =
      !item.paid &&
      (item.engineVersion !== 2 ||
        item.logicalStatus === "queued" ||
        item.logicalStatus === "retrying");
    if (needsAdmission) {
      const [definition] = await db
        .select({
          maxRunsPerMinute: workflowDefinitions.maxRunsPerMinute,
          circuitOpenUntil: workflowDefinitions.circuitOpenUntil,
        })
        .from(workflowDefinitions)
        .where(
          and(
            eq(workflowDefinitions.workspaceId, item.workspaceId),
            eq(workflowDefinitions.id, item.workflowId),
          ),
        )
        .limit(1);
      if (!definition) {
        log.error(
          new Error("Due run workflow definition missing"),
          "[automations] skipping due run without definition",
          { runId: item.id, workflowId: item.workflowId },
        );
        continue;
      }
      let admission;
      try {
        admission = await reserveRunAdmissionPolicy({
          workspaceId: item.workspaceId,
          workflowId: item.workflowId,
          maxRunsPerMinute: definition.maxRunsPerMinute,
          circuitOpenUntil: definition.circuitOpenUntil,
        });
      } catch (error) {
        log.error(error, "[automations] due-run admission check failed", {
          runId: item.id,
        });
        continue;
      }
      if (!admission.ok) {
        const [deferred] = await db
          .update(workflowRuns)
          .set({
            nextAttemptAt: admission.deferUntil,
            updatedAt: new Date(),
          })
          .where(eq(workflowRuns.id, item.id))
          .returning({
            triggerEvent: workflowRuns.triggerEvent,
            applicationId: workflowRuns.applicationId,
            candidateId: workflowRuns.candidateId,
          });
        if (deferred) {
          await logTriggerSkips(db, item.workspaceId, [
            { workflowId: item.workflowId, reason: "deferred_quota", ...deferred },
          ]).catch((error) => log.warn({ error }, "[automations] trigger log write failed"));
        }
        log.warn(
          {
            runId: item.id,
            code: admission.code,
            deferUntil: admission.deferUntil.toISOString(),
          },
          "[automations] due run re-deferred (hard quota)",
        );
        continue;
      }
    }
    try {
      if (item.engineVersion === 2) await runWorkflowV2(item.id);
      else await runWorkflow(item.id);
      queued += 1;
    } catch (error) {
      log.error(error, "[automations] due run execution rejected", {
        runId: item.id,
        engineVersion: item.engineVersion,
      });
    }
  }
  return { queued };
}
