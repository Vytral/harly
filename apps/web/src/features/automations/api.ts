import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { ApiError, decodeCursor, paginate } from "@harly/api";
import { db, workflowDefinitions, workflowRuns } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { actorCanAccess } from "@/features/workspaces/actor-access";
import { logAuditEvent } from "@/lib/audit-log";

import { assertAutomationsManage } from "./activity/access";
import { acknowledgeRuns, getRunDetail, listAttention, listRuns, type RunPageInput } from "./activity/data";
import { bulkRetry, retryRun, retryRunWithCurrentVersion } from "./activity/retry";
import { assertRunInScope } from "./activity/scope";
import type { RetryMode } from "./activity/types";
import { getWorkflow, requestCancelRun } from "./data";
import { TestRefused, testWorkflow, type TestInput } from "./explain/dry-run";
import { explainNotRun, type WhyNotInput } from "./explain/why-not";
import { viewGraph } from "./portability/data";
import { transferWorkflowOwner } from "./run-as";
import { AUTOMATIONS_ENABLED } from "./status";

/**
 * Automations as an API key sees them: the functions of the screens, run as the
 * member the key acts for, with the same audit entries. Creating from scratch,
 * editing, publishing and deleting stay out of the public API.
 */

function assertAvailable(actor: WorkspaceSearchActor) {
  if (!AUTOMATIONS_ENABLED) throw ApiError.forbidden("Automations are turned off on this installation.");
  assertAutomationsManage(actor);
}

async function audit(
  actor: WorkspaceSearchActor,
  action: string,
  resourceType: "workflow" | "workflow_run",
  resourceId: string | undefined,
  metadata: Record<string, unknown> = {},
) {
  await logAuditEvent({
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    action,
    resourceType,
    resourceId,
    metadata: { ...metadata, via: "api" },
  });
}

const summary = (row: typeof workflowDefinitions.$inferSelect) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  status: row.status,
  enabled: row.enabled,
  triggerEvent: row.triggerEvent,
  version: row.definitionVersion,
  runsAsUserId: row.createdById,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export async function listAutomationsForApi(
  actor: WorkspaceSearchActor,
  input: { cursor?: string; limit: number },
) {
  assertAvailable(actor);
  const after = decodeCursor(input.cursor ?? null);
  // The timestamp as text: a JavaScript date would drop its microseconds.
  const createdText = sql<string>`${workflowDefinitions.createdAt}::text`;
  const rows = await db
    .select({ row: workflowDefinitions, createdText })
    .from(workflowDefinitions)
    .where(
      and(
        eq(workflowDefinitions.workspaceId, actor.workspaceId),
        isNull(workflowDefinitions.deletedAt),
        after
          ? sql`(${workflowDefinitions.createdAt}, ${workflowDefinitions.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(workflowDefinitions.createdAt), desc(workflowDefinitions.id))
    .limit(input.limit + 1);
  const { items, meta } = paginate(rows, input.limit, (item) => ({ createdAt: item.createdText, id: item.row.id }));
  return { items: items.map((item) => summary(item.row)), meta };
}

export async function getAutomationForApi(actor: WorkspaceSearchActor, id: string) {
  assertAvailable(actor);
  const workflow = await getWorkflow({ workspaceId: actor.workspaceId, id });
  const view = await viewGraph(actor, workflow.graph);
  return {
    ...summary(workflow),
    draftRevision: workflow.draftRevision,
    hasUnpublishedChanges: workflow.hasUnpublishedChanges,
    limits: {
      maxRunsPerMinute: workflow.maxRunsPerMinute,
      maxExternalActionsPerMinute: workflow.maxExternalActionsPerMinute,
      circuitBreakerThreshold: workflow.circuitBreakerThreshold,
      circuitBreakerCooldownSeconds: workflow.circuitBreakerCooldownSeconds,
    },
    graph: view.graph,
    withheld: view.withheld,
  };
}

const page = (result: { nextCursor: string | null; items: unknown[] }, limit: number) => ({
  items: result.items,
  meta: { hasMore: result.nextCursor !== null, limit, nextCursor: result.nextCursor },
});

export async function listRunsForApi(
  actor: WorkspaceSearchActor,
  input: Omit<RunPageInput, "limit"> & { attention?: boolean; limit: number },
) {
  assertAvailable(actor);
  const { attention, ...filters } = input;
  await assertCanOpen(actor, "candidate", filters.candidateId);
  const result = attention ? await listAttention(actor, filters) : await listRuns(actor, filters);
  return page(result, input.limit);
}

/** A record the member cannot open reads like one that does not exist. */
async function assertCanOpen(
  actor: WorkspaceSearchActor,
  resource: "candidate" | "application",
  id: string | null | undefined,
) {
  if (id && !(await actorCanAccess(actor, resource, id))) {
    throw ApiError.notFound(resource === "candidate" ? "Candidate not found." : "Application not found.");
  }
}

/** A run of that automation, or not found. */
async function assertRunOf(actor: WorkspaceSearchActor, workflowId: string, runId: string) {
  const [run] = await db
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workspaceId, actor.workspaceId),
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.id, runId),
      ),
    );
  if (!run) throw ApiError.notFound("Run not found.");
}

export async function getRunForApi(actor: WorkspaceSearchActor, workflowId: string, runId: string) {
  assertAvailable(actor);
  await assertRunOf(actor, workflowId, runId);
  return getRunDetail(actor, runId);
}

/** The id of the run now queued: a new one on the current version, the same one otherwise. */
export async function retryRunForApi(
  actor: WorkspaceSearchActor,
  workflowId: string,
  runId: string,
  mode: RetryMode,
) {
  assertAvailable(actor);
  await assertRunOf(actor, workflowId, runId);
  if (mode === "current") {
    const run = await retryRunWithCurrentVersion(actor, { runId });
    await audit(actor, "automation.run.retried_current_version", "workflow_run", runId, { retryRunId: run.id });
    return { runId: run.id };
  }
  await retryRun(actor, { runId });
  await audit(actor, "automation.run.retry_requested", "workflow_run", runId);
  return { runId };
}

export async function bulkRetryForApi(actor: WorkspaceSearchActor, runIds: string[], mode: RetryMode) {
  assertAvailable(actor);
  assertNotDemo();
  const items = await bulkRetry(actor, { runIds, mode });
  const retriedRunIds = items.filter((item) => item.status === "done").map((item) => item.runId);
  await audit(actor, "automation.runs.bulk_retry", "workflow_run", undefined, {
    mode,
    requested: items.length,
    retriedRunIds,
  });
  return { items };
}

export async function acknowledgeRunsForApi(actor: WorkspaceSearchActor, runIds: string[]) {
  assertAvailable(actor);
  const marked = await acknowledgeRuns(actor, runIds);
  if (marked.length > 0) {
    await audit(actor, "automation.runs.acknowledged", "workflow_run", marked.length === 1 ? marked[0] : undefined, {
      runIds: marked,
    });
  }
  return { acknowledgedRunIds: marked };
}

export async function cancelRunForApi(actor: WorkspaceSearchActor, workflowId: string, runId: string) {
  assertAvailable(actor);
  assertNotDemo();
  await assertRunOf(actor, workflowId, runId);
  await assertRunInScope(actor, runId);
  await requestCancelRun({ workspaceId: actor.workspaceId, id: runId });
  await audit(actor, "automation.run.cancel_requested", "workflow_run", runId);
  return { runId };
}

export async function transferOwnerForApi(actor: WorkspaceSearchActor, id: string, userId: string) {
  assertAvailable(actor);
  assertNotDemo();
  const result = await transferWorkflowOwner({
    workspaceId: actor.workspaceId,
    id,
    actorId: actor.userId,
    newOwnerId: userId,
  });
  await audit(actor, "automation.run_as_changed", "workflow", id, {
    from: result.previousOwnerId,
    to: userId,
    version: result.version,
  });
  return { id, runsAsUserId: userId, version: result.version };
}

/** A refusal of the test and explanation screens, in the API's envelope. */
async function refusable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof TestRefused)) throw error;
    if (error.code === "workflowNotFound") throw ApiError.notFound("Automation not found.");
    throw ApiError.unprocessable("This cannot be explained for the request as it stands.", { reason: error.code });
  }
}

export async function explainNotRunForApi(actor: WorkspaceSearchActor, input: WhyNotInput) {
  assertAvailable(actor);
  await assertCanOpen(actor, "candidate", input.candidateId);
  await assertCanOpen(actor, "application", input.applicationId);
  return refusable(() => explainNotRun(actor, input));
}

export async function dryRunForApi(
  actor: WorkspaceSearchActor,
  input: {
    workflowId: string;
    definition: "draft" | "published";
    subject: TestInput["subject"];
    scenario?: TestInput["scenario"];
    webhookPayload?: unknown;
  },
) {
  assertAvailable(actor);
  if (input.subject.kind === "candidate") await assertCanOpen(actor, "candidate", input.subject.candidateId);
  const definition: TestInput["definition"] =
    input.definition === "published"
      ? { kind: "published" }
      : { kind: "draft", graph: (await getWorkflow({ workspaceId: actor.workspaceId, id: input.workflowId })).graph };
  return refusable(() => testWorkflow(actor, { ...input, definition }));
}
