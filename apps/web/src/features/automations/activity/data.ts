import "server-only";

import { and, asc, count, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import { ApiError, decodeCursor, encodeCursor } from "@harly/api";
import {
  applications,
  candidates,
  db,
  jobs,
  user,
  workflowApprovalVotes,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
  workflowRunSteps,
  workspaceSettings,
  type WorkflowRun,
} from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import {
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";

import { parseGraph, type WorkflowGraphV2 } from "../definition/schema-v2";
import { effectiveApprovalPolicy } from "../runtime/approval-policy";
import { assertAutomationsManage } from "./access";
import { errorCode } from "./error-text";
import { checkRetry, hasBeenRetried, isFailed } from "./retry";
import { resolveRunSubjects } from "./subjects";
import {
  BULK_RETRY_LIMIT,
  type Acknowledgement,
  type RetryOption,
  type RunDetail,
  type RunListItem,
  type RunListPage,
  type RunStateFilter,
  type RunStepView,
} from "./types";

export const RUN_PAGE_SIZE = 50;
/** The tab badge stops counting here. */
export const ATTENTION_COUNT_CAP = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `timestamptz::text`, as the cursor carries it. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

/** The state shown is `logical_status`; runs of the first engine only have `status`. */
const STATES: Record<RunStateFilter, { current: string[]; legacy: string[] }> = {
  running: { current: ["queued", "running", "retrying"], legacy: ["running"] },
  waiting: { current: ["waiting"], legacy: [] },
  succeeded: { current: ["succeeded", "completed_with_warnings"], legacy: ["succeeded"] },
  failed: { current: ["failed"], legacy: ["failed", "dead_letter"] },
  uncertain: { current: ["uncertain"], legacy: [] },
  cancelled: { current: ["cancelled"], legacy: ["cancelled"] },
  stopped: { current: ["stopped"], legacy: ["skipped"] },
};

function stateWhere(state: RunStateFilter): SQL {
  const { current, legacy } = STATES[state];
  return or(
    inArray(workflowRuns.logicalStatus, current),
    legacy.length
      ? and(isNull(workflowRuns.logicalStatus), inArray(workflowRuns.status, legacy as WorkflowRun["status"][]))
      : undefined,
  )!;
}

export type RunFilters = {
  workflowId?: string;
  state?: RunStateFilter;
  /** Calendar days in the workspace's time zone, inclusive. */
  from?: string;
  to?: string;
  candidateId?: string;
};

export type RunPageInput = RunFilters & { cursor?: string | null; limit?: number };

// The timestamp as text: a JavaScript date would drop its microseconds.
const startedText = sql<string>`${workflowRuns.startedAt}::text`;
const newestFirst = [desc(workflowRuns.startedAt), desc(workflowRuns.id)];

function after(cursor: string | null | undefined): SQL | undefined {
  const parsed = decodeCursor(cursor ?? null);
  if (!parsed) return undefined;
  if (!UUID.test(parsed.id) || !TIMESTAMP.test(parsed.createdAt)) {
    throw ApiError.badRequest("Invalid `cursor`.");
  }
  return sql`(${workflowRuns.startedAt}, ${workflowRuns.id}) < (${parsed.createdAt}::timestamptz, ${parsed.id}::uuid)`;
}

async function workspaceZone(database: typeof db, workspaceId: string): Promise<string> {
  const [row] = await database
    .select({ timeZone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  try {
    new Intl.DateTimeFormat("en", { timeZone: row?.timeZone || "UTC" });
    return row?.timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Runs about one person, or null when the viewer may not ask about them. */
async function personWhere(
  database: typeof db,
  actor: WorkspaceSearchActor,
  candidateId: string,
): Promise<SQL | null> {
  if (!UUID.test(candidateId)) return null;
  if (isUnrestrictedScope(actor.scope)) return eq(workflowRuns.candidateId, candidateId);
  const [visible] = await database
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        eq(candidates.id, candidateId),
        candidateScopeSql(actor, candidates.id),
      ),
    )
    .limit(1);
  if (!visible) return null;
  // Also not the runs about an application they may not see.
  return and(
    eq(workflowRuns.candidateId, candidateId),
    or(
      isNull(workflowRuns.applicationId),
      sql`exists (select 1 from ${applications} inner join ${jobs} on ${jobs.id} = ${applications.jobId} where ${applications.id} = ${workflowRuns.applicationId} and ${applications.workspaceId} = ${actor.workspaceId} and ${jobs.deletedAt} is null and ${jobScopeSql(actor)})`,
    ),
  )!;
}

const listColumns = {
  id: workflowRuns.id,
  workflowId: workflowRuns.workflowId,
  workflowName: workflowDefinitions.name,
  engineVersion: workflowRuns.engineVersion,
  versionId: workflowRuns.versionId,
  status: workflowRuns.status,
  logicalStatus: workflowRuns.logicalStatus,
  cursorNodeId: workflowRuns.cursorNodeId,
  triggerEvent: workflowRuns.triggerEvent,
  triggerPayload: workflowRuns.triggerPayload,
  candidateId: workflowRuns.candidateId,
  applicationId: workflowRuns.applicationId,
  error: workflowRuns.error,
  acknowledgedAt: workflowRuns.acknowledgedAt,
  acknowledgedById: workflowRuns.acknowledgedById,
  startedAt: workflowRuns.startedAt,
  cursorAt: startedText,
};

function selectRuns(database: typeof db, where: (SQL | undefined)[], limit: number) {
  return database
    .select(listColumns)
    .from(workflowRuns)
    .innerJoin(
      workflowDefinitions,
      and(
        eq(workflowDefinitions.id, workflowRuns.workflowId),
        eq(workflowDefinitions.workspaceId, workflowRuns.workspaceId),
      ),
    )
    .where(and(...where))
    .orderBy(...newestFirst)
    .limit(limit);
}

type ListRow = Awaited<ReturnType<typeof selectRuns>>[number];

async function memberNames(database: typeof db, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await database.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

function acknowledgement(
  run: { acknowledgedAt: Date | null; acknowledgedById: string | null },
  names: Map<string, string>,
): Acknowledgement | null {
  return run.acknowledgedAt
    ? { at: run.acknowledgedAt.toISOString(), byName: names.get(run.acknowledgedById ?? "") ?? null }
    : null;
}

/** A graph an older or newer version wrote may not parse: the run still lists. */
function readGraph(value: unknown): WorkflowGraphV2 | null {
  try {
    return parseGraph(value);
  } catch {
    return null;
  }
}

async function present(
  database: typeof db,
  actor: WorkspaceSearchActor,
  rows: ListRow[],
): Promise<RunListItem[]> {
  if (rows.length === 0) return [];
  const failedRows = rows.filter((row) => ["failed", "uncertain", "dead_letter"].includes(row.logicalStatus ?? row.status));
  const versionIds = [...new Set(failedRows.map((row) => row.versionId).filter((id): id is string => Boolean(id)))];
  const [subjects, names, versions, executions, legacySteps] = await Promise.all([
    resolveRunSubjects(actor, rows, database),
    memberNames(database, rows.map((row) => row.acknowledgedById)),
    versionIds.length
      ? database
          .select({ id: workflowDefinitionVersions.id, graph: workflowDefinitionVersions.graph })
          .from(workflowDefinitionVersions)
          .where(
            and(
              eq(workflowDefinitionVersions.workspaceId, actor.workspaceId),
              inArray(workflowDefinitionVersions.id, versionIds),
            ),
          )
      : [],
    failedRows.length
      ? database
          .select({
            runId: workflowNodeExecutions.runId,
            nodeId: workflowNodeExecutions.nodeId,
            errorDetails: workflowNodeExecutions.errorDetails,
          })
          .from(workflowNodeExecutions)
          .where(
            and(
              eq(workflowNodeExecutions.workspaceId, actor.workspaceId),
              inArray(workflowNodeExecutions.runId, failedRows.map((row) => row.id)),
              inArray(workflowNodeExecutions.status, ["failed", "uncertain"]),
            ),
          )
      : [],
    failedRows.some((row) => row.engineVersion === 1)
      ? database
          .select({ runId: workflowRunSteps.runId, actionType: workflowRunSteps.actionType })
          .from(workflowRunSteps)
          .where(
            and(
              eq(workflowRunSteps.workspaceId, actor.workspaceId),
              inArray(workflowRunSteps.runId, failedRows.map((row) => row.id)),
              eq(workflowRunSteps.status, "failed"),
            ),
          )
      : [],
  ]);
  const graphs = new Map(versions.map((version) => [version.id, readGraph(version.graph)]));
  const failures = new Map(executions.map((row) => [`${row.runId}:${row.nodeId}`, row.errorDetails]));
  const legacy = new Map(legacySteps.map((row) => [row.runId, row.actionType]));

  return rows.map((row) => {
    const node = graphs.get(row.versionId ?? "")?.nodes.find((item) => item.id === row.cursorNodeId);
    const failed = failedRows.includes(row);
    const details = failures.get(`${row.id}:${row.cursorNodeId}`) as { category?: string } | null | undefined;
    return {
      id: row.id,
      workflowId: row.workflowId,
      workflowName: row.workflowName,
      state: row.logicalStatus ?? row.status,
      triggerEvent: row.triggerEvent,
      startedAt: row.startedAt.toISOString(),
      subject: subjects.get(row.id)!.subject,
      step: !failed
        ? null
        : node
          ? node.type === "action"
            ? node.actionType
            : node.type
          : (legacy.get(row.id) ?? null),
      errorCode: errorCode(row.error),
      errorCategory: errorCode(details?.category ?? null),
      acknowledged: acknowledgement(row, names),
    };
  });
}

function page(rows: ListRow[], limit: number): { rows: ListRow[]; nextCursor: string | null } {
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  return {
    rows: shown,
    nextCursor: rows.length > limit && last ? encodeCursor({ createdAt: last.cursorAt, id: last.id }) : null,
  };
}

const pageSize = (limit: number | undefined) => Math.max(1, Math.min(limit ?? RUN_PAGE_SIZE, RUN_PAGE_SIZE));

/** Every run of the workspace, newest first, one page at a time. */
export async function listRuns(
  actor: WorkspaceSearchActor,
  input: RunPageInput = {},
  database: typeof db = db,
): Promise<RunListPage> {
  assertAutomationsManage(actor);
  const limit = pageSize(input.limit);
  const person = input.candidateId ? await personWhere(database, actor, input.candidateId) : undefined;
  if (person === null) return { items: [], nextCursor: null };
  const zone = input.from || input.to ? await workspaceZone(database, actor.workspaceId) : "UTC";
  const rows = await selectRuns(
    database,
    [
      eq(workflowRuns.workspaceId, actor.workspaceId),
      input.workflowId && UUID.test(input.workflowId) ? eq(workflowRuns.workflowId, input.workflowId) : undefined,
      input.state && STATES[input.state] ? stateWhere(input.state) : undefined,
      input.from && DAY.test(input.from)
        ? sql`${workflowRuns.startedAt} >= (${input.from}::date::timestamp at time zone ${zone})`
        : undefined,
      input.to && DAY.test(input.to)
        ? sql`${workflowRuns.startedAt} < ((${input.to}::date + 1)::timestamp at time zone ${zone})`
        : undefined,
      person,
      after(input.cursor),
    ],
    limit + 1,
  );
  const shown = page(rows, limit);
  return { items: await present(database, actor, shown.rows), nextCursor: shown.nextCursor };
}

// Written out so Postgres can use the partial index on attention.
const needsAttention = sql`${workflowRuns.logicalStatus} in ('failed', 'uncertain') and ${workflowRuns.acknowledgedAt} is null`;
const needsAttentionLegacy = sql`${workflowRuns.engineVersion} = 1 and ${workflowRuns.status} in ('failed', 'dead_letter') and ${workflowRuns.acknowledgedAt} is null`;

/** Failed or uncertain runs nobody has dealt with, newest first. */
export async function listAttention(
  actor: WorkspaceSearchActor,
  input: { workflowId?: string; cursor?: string | null; limit?: number } = {},
  database: typeof db = db,
): Promise<RunListPage> {
  assertAutomationsManage(actor);
  const limit = pageSize(input.limit);
  const read = (which: SQL) =>
    selectRuns(
      database,
      [
        eq(workflowRuns.workspaceId, actor.workspaceId),
        which,
        isNull(workflowDefinitions.deletedAt),
        input.workflowId && UUID.test(input.workflowId) ? eq(workflowRuns.workflowId, input.workflowId) : undefined,
        after(input.cursor),
      ],
      limit + 1,
    );
  const [current, legacy] = await Promise.all([read(needsAttention), read(needsAttentionLegacy)]);
  const rows = [...current, ...legacy].sort((a, b) =>
    a.cursorAt === b.cursorAt ? b.id.localeCompare(a.id) : b.startedAt.getTime() - a.startedAt.getTime() || b.cursorAt.localeCompare(a.cursorAt),
  );
  const shown = page(rows, limit);
  return { items: await present(database, actor, shown.rows), nextCursor: shown.nextCursor };
}

/** How many runs need attention, counting no further than the badge shows. */
export async function countAttention(actor: WorkspaceSearchActor, database: typeof db = db): Promise<number> {
  assertAutomationsManage(actor);
  const read = async (which: SQL) => {
    const capped = database
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .innerJoin(
        workflowDefinitions,
        and(eq(workflowDefinitions.id, workflowRuns.workflowId), isNull(workflowDefinitions.deletedAt)),
      )
      .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), which))
      .limit(ATTENTION_COUNT_CAP + 1)
      .as("capped");
    const [row] = await database.select({ total: count() }).from(capped);
    return Number(row?.total ?? 0);
  };
  const [current, legacy] = await Promise.all([read(needsAttention), read(needsAttentionLegacy)]);
  return Math.min(current + legacy, ATTENTION_COUNT_CAP + 1);
}

/** Records that someone has dealt with a failure. Returns the runs it marked. */
export async function acknowledgeRuns(
  actor: WorkspaceSearchActor,
  runIds: string[],
  database: typeof db = db,
): Promise<string[]> {
  assertAutomationsManage(actor);
  assertNotDemo();
  const ids = [...new Set(runIds)].filter((id) => UUID.test(id));
  if (ids.length === 0 || ids.length > BULK_RETRY_LIMIT) {
    const t = await getTranslations("features.automations.activity");
    throw ApiError.badRequest(t("bulkLimit", { count: BULK_RETRY_LIMIT }));
  }
  const rows = await database
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), inArray(workflowRuns.id, ids)));
  const subjects = await resolveRunSubjects(actor, rows, database);
  const allowed = rows.filter((run) => subjects.get(run.id)!.subject.kind !== "restricted").map((run) => run.id);
  if (allowed.length === 0) return [];
  const marked = await database
    .update(workflowRuns)
    .set({ acknowledgedAt: new Date(), acknowledgedById: actor.userId, updatedAt: new Date() })
    .where(
      and(
        eq(workflowRuns.workspaceId, actor.workspaceId),
        inArray(workflowRuns.id, allowed),
        isNull(workflowRuns.acknowledgedAt),
        or(needsAttention, needsAttentionLegacy),
      ),
    )
    .returning({ id: workflowRuns.id });
  return marked.map((row) => row.id);
}

/** What the filters and the list cards need to know about each automation. */
export async function listWorkflowStats(actor: WorkspaceSearchActor, database: typeof db = db) {
  assertAutomationsManage(actor);
  const rows = (await database.execute(sql`
    select d."id", d."name", d."auto_paused_at", d."circuit_open_until", last."started_at" as last_run_at,
      (select count(*) from "workflow_runs" r
        where r."workspace_id" = d."workspace_id" and r."workflow_id" = d."id"
          and r."started_at" >= now() - interval '7 days'
          and (r."logical_status" in ('failed', 'uncertain')
            or (r."logical_status" is null and r."status" in ('failed', 'dead_letter')))) as failures
    from "workflow_definitions" d
    left join lateral (
      select r."started_at" from "workflow_runs" r
      where r."workspace_id" = d."workspace_id" and r."workflow_id" = d."id"
      order by r."started_at" desc limit 1
    ) last on true
    where d."workspace_id" = ${actor.workspaceId} and d."deleted_at" is null
    order by d."name"
  `)) as unknown as Record<string, unknown>[];
  const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    lastRunAt: iso(row.last_run_at),
    failures: Number(row.failures),
    pausedByHarly: Boolean(row.auto_paused_at),
    circuitOpenUntil:
      row.circuit_open_until && new Date(row.circuit_open_until as string) > new Date()
        ? iso(row.circuit_open_until)
        : null,
  }));
}

export type WorkflowStats = Awaited<ReturnType<typeof listWorkflowStats>>[number];

/** One run, step by step. Stored payloads, inputs and outputs stay on the server. */
export async function getRunDetail(
  actor: WorkspaceSearchActor,
  runId: string,
  database: typeof db = db,
): Promise<RunDetail> {
  assertAutomationsManage(actor);
  const t = await getTranslations("server.automations.data");
  if (!UUID.test(runId)) throw ApiError.notFound(t("runNotFound"));
  const [run] = await database
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), eq(workflowRuns.id, runId)))
    .limit(1);
  if (!run) throw ApiError.notFound(t("runNotFound"));
  const [definition] = await database
    .select({ name: workflowDefinitions.name })
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.workspaceId, actor.workspaceId), eq(workflowDefinitions.id, run.workflowId)))
    .limit(1);

  const [subjects, retriedAsRunId, steps, same, current, names] = await Promise.all([
    resolveRunSubjects(actor, [run], database),
    hasBeenRetried(database, run),
    run.engineVersion === 2 ? graphSteps(database, run) : legacySteps(database, run),
    checkRetry(database, actor, run, "same"),
    checkRetry(database, actor, run, "current"),
    memberNames(database, [run.acknowledgedById]),
  ]);
  const option = (check: typeof same): RetryOption =>
    check.ok ? { allowed: true } : { allowed: false, reason: check.reason };

  return {
    id: run.id,
    workflowId: run.workflowId,
    workflowName: definition?.name ?? "",
    state: run.logicalStatus ?? run.status,
    triggerEvent: run.triggerEvent,
    version: steps.version ?? run.definitionVersion,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    durationMs: run.finishedAt ? run.finishedAt.getTime() - run.startedAt.getTime() : null,
    subject: subjects.get(run.id)!.subject,
    errorCode: run.cancelledAt && !isFailed(run) ? null : errorCode(run.error),
    acknowledged: acknowledgement(run, names),
    retryOfRunId: run.replayOfRunId,
    retriedAsRunId,
    steps: steps.steps,
    retry: { same: option(same), current: option(current) },
  };
}

async function legacySteps(database: typeof db, run: WorkflowRun): Promise<{ steps: RunStepView[]; version?: number }> {
  const rows = await database
    .select()
    .from(workflowRunSteps)
    .where(and(eq(workflowRunSteps.workspaceId, run.workspaceId), eq(workflowRunSteps.runId, run.id)))
    .orderBy(asc(workflowRunSteps.startedAt));
  return {
    steps: rows.map((row) => ({
      id: row.id,
      nodeId: String(row.stepIndex),
      kind: "action",
      actionType: row.actionType,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
      attempts: [],
      error: row.status === "failed" ? { code: "ACTION_FAILED", category: null } : null,
      outcome: null,
      condition: null,
      wait: null,
      approval: null,
    })),
  };
}

function stepOutcome(output: unknown) {
  const data = (output ?? {}) as { skipped?: unknown; noAccess?: unknown; withheld?: unknown };
  const count = (value: unknown) => (typeof value === "number" ? value : 0);
  const outcome = {
    skipped: typeof data.skipped === "string" ? errorCode(data.skipped) : null,
    noAccess: count(data.noAccess),
    withheld: count(data.withheld),
  };
  return outcome.skipped || outcome.noAccess || outcome.withheld ? outcome : null;
}

async function graphSteps(database: typeof db, run: WorkflowRun): Promise<{ steps: RunStepView[]; version?: number }> {
  const [version] = run.versionId
    ? await database
        .select({ version: workflowDefinitionVersions.version, graph: workflowDefinitionVersions.graph })
        .from(workflowDefinitionVersions)
        .where(
          and(
            eq(workflowDefinitionVersions.workspaceId, run.workspaceId),
            eq(workflowDefinitionVersions.id, run.versionId),
          ),
        )
        .limit(1)
    : [];
  const graph = version ? readGraph(version.graph) : null;
  const executions = await database
    .select()
    .from(workflowNodeExecutions)
    .where(and(eq(workflowNodeExecutions.workspaceId, run.workspaceId), eq(workflowNodeExecutions.runId, run.id)))
    .orderBy(asc(workflowNodeExecutions.createdAt));
  const ids = executions.map((execution) => execution.id);
  const [attempts, votes] = ids.length
    ? await Promise.all([
        database
          .select()
          .from(workflowNodeAttempts)
          .where(
            and(
              eq(workflowNodeAttempts.workspaceId, run.workspaceId),
              inArray(workflowNodeAttempts.executionId, ids),
            ),
          )
          .orderBy(asc(workflowNodeAttempts.attemptNo)),
        database
          .select()
          .from(workflowApprovalVotes)
          .where(
            and(
              eq(workflowApprovalVotes.workspaceId, run.workspaceId),
              inArray(workflowApprovalVotes.executionId, ids),
            ),
          )
          .orderBy(asc(workflowApprovalVotes.createdAt)),
      ])
    : [[], []];

  const views = executions.map((execution) => {
    const node = graph?.nodes.find((item) => item.id === execution.nodeId);
    const eligible =
      node?.type === "approval" ? effectiveApprovalPolicy(node, execution.inputSnapshot).eligibleActorIds : [];
    return { execution, node, eligible };
  });
  const names = await memberNames(database, [
    ...views.flatMap((view) => view.eligible),
    ...votes.map((vote) => vote.actorId),
  ]);

  return {
    version: version?.version,
    steps: views.map(({ execution, node, eligible }) => {
      const failed = execution.status === "failed" || execution.status === "uncertain";
      const details = execution.errorDetails as { category?: string } | null;
      const output = execution.output as { matched?: unknown } | null;
      return {
        id: execution.id,
        nodeId: execution.nodeId,
        kind: node?.type ?? "action",
        actionType: node?.type === "action" ? node.actionType : null,
        status: execution.status,
        startedAt: (execution.startedAt ?? execution.createdAt).toISOString(),
        finishedAt: execution.finishedAt?.toISOString() ?? null,
        attempts: attempts
          .filter((attempt) => attempt.executionId === execution.id)
          .map((attempt) => ({
            number: attempt.attemptNo,
            status: attempt.status,
            errorCode: errorCode(attempt.errorCode),
            startedAt: attempt.startedAt.toISOString(),
          })),
        error: failed
          ? { code: errorCode(execution.errorCode ?? "NODE_FAILED"), category: errorCode(details?.category ?? null) }
          : null,
        outcome: execution.status === "succeeded" ? stepOutcome(execution.output) : null,
        condition:
          node?.type === "condition"
            ? {
                tree: node.tree,
                matched: typeof output?.matched === "boolean" ? output.matched : null,
              }
            : null,
        wait:
          node?.type === "delay" || node?.type === "wait"
            ? {
                kind: node.type === "delay" ? "delay" : node.kind,
                eventName: node.type === "wait" ? (node.eventName ?? null) : null,
                until: execution.deadlineAt?.toISOString() ?? null,
                durationMs: node.type === "delay" ? (node.durationMs ?? null) : null,
              }
            : null,
        approval:
          node?.type === "approval"
            ? {
                eligibleIds: eligible,
                eligible: eligible.flatMap((id) => names.get(id) ?? []),
                votes: votes
                  .filter((vote) => vote.executionId === execution.id)
                  .map((vote) => ({
                    name: names.get(vote.actorId) ?? null,
                    decision: vote.decision,
                    at: vote.createdAt.toISOString(),
                  })),
              }
            : null,
      };
    }),
  };
}
