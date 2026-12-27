import "server-only";

import { and, eq, sql, type SQL } from "drizzle-orm";

import { db, workflowDefinitions, workflowDefinitionVersions } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { createLogger } from "@/lib/logger";

import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { createTriggeredRun, type RunnableWorkflow } from "../create-run";
import { jsonValueSchema, workflowGraphV2Schema } from "../definition/schema-v2";
import type { WorkflowEvent } from "../schema";
import { AUTOMATIONS_ENABLED } from "../status";
import { workspaceDay } from "../trigger-log";
import { CATCH_UP_DAYS } from "./config";
import { dueRowsSql, occurrenceSql, toDueRow, TIME_TRIGGER_SOURCES, type DueRow } from "./sources";

const log = createLogger("automations");

/** How often each time workflow is looked at. */
export const SCAN_INTERVAL_MS = 5 * 60_000;
const BATCH_SIZE = 200;
/** Leaves the rest of the scheduler tick to the queue and the other sweeps. */
const BUDGET_MS = 10_000;

export function timeSourceEventId(trigger: string, row: Pick<DueRow, "recordId" | "occurrence">) {
  return `time:${trigger}:${row.recordId}:${row.occurrence}`;
}

export type ScanResult = { workflowsScanned: number; runsCreated: number; skipped: number };

/**
 * Starts runs for what came due. Each workflow is claimed on its own, every run
 * commits on its own, and what does not fit the tick stays due for the next.
 */
export async function scanTimeTriggers(
  input: { now?: Date; budgetMs?: number; batchSize?: number; database?: typeof db } = {},
): Promise<ScanResult> {
  assertNotDemo();
  const result: ScanResult = { workflowsScanned: 0, runsCreated: 0, skipped: 0 };
  if (!AUTOMATIONS_ENABLED) return result;
  const database = input.database ?? db;
  const now = input.now ?? new Date();
  const batchSize = input.batchSize ?? BATCH_SIZE;
  const deadline = Date.now() + (input.budgetMs ?? BUDGET_MS);
  const seen = new Set<string>();

  while (Date.now() < deadline) {
    const id = await claimNext(database, now);
    // A backlog comes back to the front; it waits for the next tick.
    if (!id || seen.has(id)) {
      if (id) await dueAgain(database, id, now);
      break;
    }
    seen.add(id);
    try {
      const full = await scanWorkflow(database, id, now, input.now, batchSize, deadline, result);
      if (full) await dueAgain(database, id, now);
      result.workflowsScanned += 1;
    } catch (error) {
      log.error(error, "[automations] time scan failed for a workflow", { workflowId: id });
    }
  }
  return result;
}

async function claimNext(database: typeof db, now: Date): Promise<string | null> {
  const at = now.toISOString();
  const next = new Date(now.getTime() + SCAN_INTERVAL_MS).toISOString();
  const rows = (await database.execute(sql`
    update workflow_definitions set next_scan_at = ${next}::timestamptz
    where id = (
      select w.id from workflow_definitions w
      where w.next_scan_at is not null and w.next_scan_at <= ${at}::timestamptz
        and w.enabled and w.status = 'published' and w.deleted_at is null and w.engine_version = 2
        and not exists (select 1 from workspace_automation_policies p where p.workspace_id = w.workspace_id and not p.enabled)
      order by w.next_scan_at
      limit 1
      for update skip locked
    )
    returning id
  `)) as unknown as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}

async function dueAgain(database: typeof db, workflowId: string, now: Date) {
  await database
    .update(workflowDefinitions)
    .set({ nextScanAt: now })
    .where(eq(workflowDefinitions.id, workflowId));
}

/** Returns whether due records may be left over. */
async function scanWorkflow(
  database: typeof db,
  workflowId: string,
  now: Date,
  clock: Date | undefined,
  batchSize: number,
  deadline: number,
  result: ScanResult,
): Promise<boolean> {
  const [workflow] = await database
    .select()
    .from(workflowDefinitions)
    .where(eq(workflowDefinitions.id, workflowId))
    .limit(1);
  if (!workflow?.publishedVersionId || !TIME_TRIGGER_SOURCES.has(workflow.triggerEvent)) return false;
  const triggerEvent = workflow.triggerEvent as WorkflowEvent;
  const schedule = TRIGGER_ENTRIES.get(triggerEvent)?.schedule;
  const activated = workflow.timeActivatedAt ?? workflow.publishedAt;
  if (!schedule || !activated) return false;

  const [version] = await database
    .select({
      id: workflowDefinitionVersions.id,
      graph: workflowDefinitionVersions.graph,
      schemaVersion: workflowDefinitionVersions.schemaVersion,
    })
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.id, workflow.publishedVersionId),
        eq(workflowDefinitionVersions.workflowId, workflow.id),
      ),
    )
    .limit(1);
  const graph = version?.schemaVersion === 2 ? workflowGraphV2Schema.safeParse(version.graph) : null;
  if (!version || !graph?.success) {
    log.error(new Error("Published workflow definition cannot be read"), "[automations] time scan skipped", { workflowId });
    return false;
  }

  const catchUp = new Date(now.getTime() - CATCH_UP_DAYS * 86_400_000);
  const query = dueRowsSql(
    {
      workspaceId: workflow.workspaceId,
      trigger: triggerEvent,
      schedule,
      filter: (workflow.trigger as { filter?: Record<string, unknown> }).filter ?? {},
      from: activated > catchUp ? activated : catchUp,
      until: now,
      now,
      guardStageEdit: true,
      where: await unhandled(database, workflow, now),
    },
    batchSize,
  );
  if (!query) return false;
  const rows = ((await database.execute(query)) as unknown as Record<string, unknown>[]).map(toDueRow);

  for (const row of rows) {
    if (Date.now() >= deadline) return true;
    const payload = timePayload(triggerEvent, row);
    const created = await createTriggeredRun(database, {
      workspaceId: workflow.workspaceId,
      workflow: workflow as RunnableWorkflow,
      version: { id: version.id, entryNodeId: graph.data.entryNodeId },
      triggerEvent,
      payload,
      context: jsonValueSchema.parse(payload),
      sourceEventId: timeSourceEventId(triggerEvent, row),
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      admit: false,
      // Unset outside tests: the run is dated by the database, like the stage
      // moves it is compared with.
      now: clock,
    });
    if (created.kind === "created") result.runsCreated += 1;
    else result.skipped += 1;
  }
  return rows.length === batchSize;
}

/**
 * Leaves out what already has a run, and what the "run again" rule already
 * refused today, so a batch never fills up with records that cannot move on.
 */
async function unhandled(
  database: typeof db,
  workflow: { id: string; workspaceId: string; triggerEvent: string; reentryPolicy: unknown },
  now: Date,
): Promise<SQL> {
  const prefix = `time:${workflow.triggerEvent}:`;
  const fired = sql`and not exists (
    select 1 from workflow_runs r
    where r.workspace_id = ${workflow.workspaceId} and r.workflow_id = ${workflow.id}::uuid
      and r.source_event_id = ${prefix}::text || s.record_id::text || ':' || ${occurrenceSql})`;
  if (!workflow.reentryPolicy) return fired;
  const day = await workspaceDay(database, workflow.workspaceId, now);
  return sql`${fired} and not exists (
    select 1 from workflow_trigger_log g
    where g.workspace_id = ${workflow.workspaceId} and g.workflow_id = ${workflow.id}::uuid
      and coalesce(g.application_id, g.candidate_id, '00000000-0000-0000-0000-000000000000'::uuid) = s.application_id
      and g.reason = 'reentry' and g.occurred_on = ${day}::date)`;
}

/** Ids only, in the shape the actions read their target from. */
function timePayload(trigger: string, row: DueRow): Record<string, unknown> {
  const record = trigger.startsWith("interview.") && trigger !== "interview.feedback_overdue"
    ? "interview"
    : trigger === "offer.expiring"
      ? "offer"
      : trigger === "task.overdue"
        ? "task"
        : null;
  return {
    application: { id: row.applicationId, candidateId: row.candidateId, jobId: row.jobId },
    applicationId: row.applicationId,
    candidateId: row.candidateId,
    jobId: row.jobId,
    ...(record ? { [record]: { id: row.recordId } } : {}),
    dueAt: row.due.toISOString(),
  };
}
