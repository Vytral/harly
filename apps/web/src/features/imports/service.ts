import "server-only";

import { and, asc, desc, eq, gt, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { z } from "zod";

import { isDemoMode } from "@harly/config";
import { candidates, db, importItems, importRuns, jobs, user, type ImportRun } from "@harly/db";

import { isJobOpenForApplications } from "@/features/jobs/visibility";
import { actorHoldsPermission, resolveActorAccess, type ActorAccess } from "@/features/workspaces/actor-access";

import { importAccess, requireImportAccess, type ImportActor } from "./access";
import { hasLiveCredentials, NO_CREDENTIALS, ownRun, sealCredentials } from "./credentials";
import { ImportError } from "./errors";
import { countRuns, countsOf, EMPTY_COUNTS, runItems, stagedItem, stageItems } from "./items";
import { INVALID_ROW_CODES } from "./rows";
import { SOURCE_ADAPTERS } from "./sources";
import {
  IMPORT_MAX_PEOPLE,
  IMPORT_MAX_ROWS_PER_CALL,
  IMPORT_SOURCES,
  RESUME_SOURCES,
  TERMINAL_STATUSES,
  UNDO_WINDOW_DAYS,
  type ImportCounts,
  type ImportItemFilter,
  type ImportItemView,
  type ImportMissing,
  type ImportPhase,
  type ImportPreview,
  type ImportPreviewFilter,
  type ImportPreviewKind,
  type ImportPreviewRow,
  type ImportRunStatus,
  type ImportRunView,
  type ImportSourceKey,
  type ImportUndoPreview,
} from "./types";
import { previewUndo, undoAccess } from "./undo";

/**
 * Everything a person can ask of an import run. Each function checks the
 * caller's access itself: `candidates:edit` on the run's job, and the run must
 * be their own unless they manage integrations.
 */

export type { ImportActor };

const rowsSchema = z
  .array(z.object({ rowNumber: z.number().int().min(2), values: z.record(z.string(), z.string()) }))
  .max(IMPORT_MAX_ROWS_PER_CALL, "too_many_rows");

const createSchema = z.object({
  source: z.enum(IMPORT_SOURCES),
  jobId: z.uuid(),
  credentials: z.record(z.string(), z.string().max(2_048)).optional(),
  rows: rowsSchema.optional(),
  autoStart: z.boolean().optional(),
  triggerAutomations: z.boolean().optional(),
  includeResumes: z.boolean().optional(),
  replaceRunId: z.uuid().optional(),
});

export type CreateImportInput = z.input<typeof createSchema>;

/** A draft older than this is nobody's work in progress. */
const STALE_DRAFT_MS = 60 * 60_000;

type Options = { actorId?: string; autoStart?: boolean; includeResumes?: boolean };

const jobIdOf = (run: ImportRun) => (run.mapping as { jobId?: string }).jobId ?? "";
const optionsOf = (run: ImportRun) => run.options as Options;
const runId = z.uuid();

const needsSource = (status: string) => status === "fetching" || status === "files";

async function loadRun(actor: ImportActor, id: string): Promise<{ run: ImportRun; access: ActorAccess }> {
  if (!runId.safeParse(id).success) throw new ImportError("not_found");
  const [run] = await db.select().from(importRuns).where(ownRun(actor.workspaceId, id));
  const access = run ? await importAccess(actor, jobIdOf(run)) : null;
  // A run somebody may not see does not exist for them.
  if (!run || !access || !(run.createdById === actor.userId || actorHoldsPermission(access, "integrations:manage"))) {
    throw new ImportError("not_found");
  }
  return { run, access };
}

/** Changes a run only if it is still in one of `from`. */
async function transition(
  run: ImportRun,
  from: readonly ImportRunStatus[],
  values: PgUpdateSetSource<typeof importRuns>,
): Promise<ImportRun> {
  try {
    const [updated] = await db
      .update(importRuns)
      // Whoever held the run is fenced off: its next write finds no lease.
      .set({ lockedAt: null, lockedBy: null, nextRunAt: null, ...values })
      .where(and(ownRun(run.workspaceId, run.id), inArray(importRuns.status, [...from])))
      .returning();
    if (!updated) throw new ImportError("not_allowed", run.id);
    return updated;
  } catch (error) {
    if (isActiveRunConflict(error)) throw new ImportError("active_run");
    throw error;
  }
}

function isActiveRunConflict(error: unknown): boolean {
  for (let current = error; typeof current === "object" && current; current = (current as { cause?: unknown }).cause) {
    const value = current as { code?: unknown; constraint_name?: unknown; constraint?: unknown };
    if (value.code === "23505" && `${value.constraint_name ?? value.constraint}` === "import_runs_active_source_uidx") return true;
  }
  return false;
}

async function requireOpenJob(workspaceId: string, jobId: string) {
  const [job] = await db
    .select({ status: jobs.status, publishedAt: jobs.publishedAt, validThrough: jobs.validThrough, deletedAt: jobs.deletedAt })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)));
  if (!job || job.deletedAt) throw new ImportError("job_not_found");
  // Drafts, closed and expired jobs take no applications, imported or not.
  if (!isJobOpenForApplications(job)) throw new ImportError("job_not_open");
}

async function cancelRun(run: ImportRun) {
  await transition(run, ["draft", "connected", "mapping", "fetching", "ready", "committing", "files", "paused", "needs_auth"], {
    status: "cancelled",
    finishedAt: new Date(),
    ...NO_CREDENTIALS,
  });
  await db.update(importItems).set({ data: null }).where(runItems(run));
}

/**
 * One run per source is active at a time. One that never started does not get
 * in the way: the caller's own is replaced, and an abandoned one too.
 */
async function makeRoom(actor: ImportActor, source: ImportSourceKey, replaceRunId: string | undefined) {
  const [current] = await db
    .select()
    .from(importRuns)
    .where(
      and(
        eq(importRuns.workspaceId, actor.workspaceId),
        eq(importRuns.source, source),
        notInArray(importRuns.status, [...TERMINAL_STATUSES]),
      ),
    );
  if (!current) return;
  const unstarted = current.status === "draft" || current.status === "ready";
  if (unstarted && (current.createdById === actor.userId || current.updatedAt.getTime() < Date.now() - STALE_DRAFT_MS)) {
    return cancelRun(current);
  }
  if (replaceRunId === current.id) {
    await loadRun(actor, current.id);
    return cancelRun(current);
  }
  throw new ImportError("active_run", current.id);
}

export async function createImportRun(actor: ImportActor, raw: CreateImportInput): Promise<{ runId: string }> {
  if (isDemoMode()) throw new ImportError("demo");
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ImportError(parsed.error.issues[0]?.message === "too_many_rows" ? "too_many_rows" : "invalid_request");
  }
  const input = parsed.data;
  await requireImportAccess(actor, input.jobId);
  await requireOpenJob(actor.workspaceId, input.jobId);

  const csv = input.source === "csv";
  // Throws with the source's own message before anything is stored.
  const credentials = csv ? null : SOURCE_ADAPTERS[input.source as Exclude<ImportSourceKey, "csv">].credentials(input.credentials ?? {});
  if (csv && input.autoStart && !input.rows?.length) throw new ImportError("no_rows");

  await makeRoom(actor, input.source, input.replaceRunId);
  const includeResumes = Boolean(input.includeResumes) && RESUME_SOURCES.includes(input.source);
  try {
    return await db.transaction(async (tx) => {
      const status: ImportRunStatus = csv ? "draft" : "fetching";
      const [run] = await tx
        .insert(importRuns)
        .values({
          workspaceId: actor.workspaceId,
          source: input.source,
          status,
          createdById: actor.userId,
          mapping: { jobId: input.jobId },
          options: { actorId: actor.userId, autoStart: Boolean(input.autoStart), includeResumes },
          triggerAutomations: Boolean(input.triggerAutomations),
          ...(credentials ? sealCredentials(credentials) : {}),
        })
        .returning();
      if (csv && input.rows?.length) await stageRows(tx, run!, input.rows);
      if (csv && input.autoStart) {
        await tx.update(importRuns).set({ status: "committing", startedAt: new Date() }).where(eq(importRuns.id, run!.id));
      }
      return { runId: run!.id };
    });
  } catch (error) {
    // Two people starting at once: the other one got there first.
    if (isActiveRunConflict(error)) throw new ImportError("active_run");
    throw error;
  }
}

async function stageRows(
  executor: Parameters<typeof stageItems>[0],
  run: ImportRun,
  rows: z.infer<typeof rowsSchema>,
) {
  await stageItems(
    executor,
    rows.map((row) =>
      stagedItem(run, { externalId: `row:${row.rowNumber}`, personId: "", values: row.values }, row.rowNumber),
    ),
  );
}

export async function appendImportRows(actor: ImportActor, id: string, raw: unknown): Promise<void> {
  const { run } = await loadRun(actor, id);
  const rows = rowsSchema.safeParse(raw);
  if (!rows.success) throw new ImportError("too_many_rows", id);
  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(importRuns).where(ownRun(actor.workspaceId, id)).for("no key update");
    if (locked?.source !== "csv" || locked.status !== "draft") throw new ImportError("not_allowed", run.id);
    await stageRows(tx, locked, rows.data);
    const [total] = await tx.select({ n: sql<number>`count(*)::int` }).from(importItems).where(runItems(run));
    if ((total?.n ?? 0) > IMPORT_MAX_PEOPLE) throw new ImportError("too_many_people", run.id);
    await tx.update(importRuns).set({ updatedAt: new Date() }).where(eq(importRuns.id, run.id));
  });
}

export async function startImportRun(
  actor: ImportActor,
  id: string,
  changes: { triggerAutomations?: boolean; includeResumes?: boolean } = {},
): Promise<void> {
  const { run } = await loadRun(actor, id);
  await requireOpenJob(actor.workspaceId, jobIdOf(run));
  const counts = await countsOf(run);
  if (counts.found === 0) throw new ImportError("no_rows", id);
  const includeResumes =
    (changes.includeResumes ?? Boolean(optionsOf(run).includeResumes)) && RESUME_SOURCES.includes(run.source as ImportSourceKey);
  if (includeResumes && !hasLiveCredentials(run)) throw new ImportError("credentials_required", id);
  await transition(run, run.source === "csv" ? ["draft", "ready"] : ["ready"], {
    status: "committing",
    startedAt: new Date(),
    triggerAutomations: changes.triggerAutomations ?? run.triggerAutomations,
    options: { ...optionsOf(run), actorId: actor.userId, includeResumes },
    ...(includeResumes ? {} : NO_CREDENTIALS),
  });
}

export async function pauseImportRun(actor: ImportActor, id: string): Promise<void> {
  const { run } = await loadRun(actor, id);
  const from = ["fetching", "committing", "files"] as const;
  await transition(run, from, { status: "paused", phase: sql`${importRuns.status}`, lastError: null });
}

function sealInput(run: ImportRun, credentials: Record<string, string> | undefined) {
  if (!credentials) return null;
  if (run.source === "csv") throw new ImportError("invalid_request", run.id);
  return sealCredentials(SOURCE_ADAPTERS[run.source as Exclude<ImportSourceKey, "csv">].credentials(credentials));
}

export async function resumeImportRun(
  actor: ImportActor,
  id: string,
  input: { credentials?: Record<string, string> } = {},
): Promise<void> {
  const { run } = await loadRun(actor, id);
  const phase = run.phase as ImportPhase | null;
  if (!phase || (run.status !== "paused" && run.status !== "needs_auth")) throw new ImportError("not_allowed", id);
  const sealed = sealInput(run, input.credentials);
  if (needsSource(phase) && !sealed && !hasLiveCredentials(run)) throw new ImportError("credentials_required", id);
  if (phase !== "files") await requireOpenJob(actor.workspaceId, jobIdOf(run));
  await transition(run, ["paused", "needs_auth"], {
    status: phase,
    phase: null,
    lastError: null,
    options: { ...optionsOf(run), actorId: actor.userId },
    cursor: run.cursor ? { ...run.cursor, failures: 0 } : null,
    ...(sealed ?? {}),
  });
}

export async function cancelImportRun(actor: ImportActor, id: string): Promise<void> {
  const { run } = await loadRun(actor, id);
  await cancelRun(run);
}

/** Erases the credential now. A run that still needed it stops. */
export async function forgetImportCredentials(actor: ImportActor, id: string): Promise<void> {
  const { run } = await loadRun(actor, id);
  await db
    .update(importRuns)
    .set({
      ...NO_CREDENTIALS,
      lockedAt: null,
      lockedBy: null,
      phase: sql`case when ${importRuns.status} in ('fetching', 'committing', 'files') then ${importRuns.status} else ${importRuns.phase} end`,
      status: sql`case when ${importRuns.status} in ('fetching', 'files') then 'needs_auth' when ${importRuns.status} = 'committing' then 'paused' else ${importRuns.status} end`,
    })
    .where(ownRun(run.workspaceId, run.id));
}

/** Failed records go round again. Rows that were never valid stay as they are. */
export async function retryFailedImportItems(
  actor: ImportActor,
  id: string,
  input: { credentials?: Record<string, string> } = {},
): Promise<void> {
  const { run } = await loadRun(actor, id);
  if (run.status !== "completed_with_errors") throw new ImportError("not_allowed", id);
  const sealed = sealInput(run, input.credentials);
  const retryable = and(
    runItems(run),
    eq(importItems.status, "failed"),
    notInArray(sql`coalesce(${importItems.errorCode}, '')`, [...INVALID_ROW_CODES]),
  );
  const failedFiles = and(runItems(run), sql`${importItems.decision}->>'file' = 'failed'`);
  const [counts] = await db
    .select({
      details: sql<number>`count(*) filter (where ${importItems.errorCode} = 'source_invalid')::int`,
      rows: sql<number>`count(*) filter (where ${importItems.data} is not null)::int`,
    })
    .from(importItems)
    .where(retryable);
  const [files] = await db.select({ n: sql<number>`count(*)::int` }).from(importItems).where(failedFiles);
  const status: ImportPhase | null = counts?.details ? "fetching" : counts?.rows ? "committing" : files?.n ? "files" : null;
  if (!status) throw new ImportError("nothing_to_retry", id);
  if ((counts?.details || files?.n) && !sealed) throw new ImportError("credentials_required", id);
  if (status !== "files") await requireOpenJob(actor.workspaceId, jobIdOf(run));
  // One transaction: a worker must not see the run before its records.
  try {
    await db.transaction(async (tx) => {
      const [requeued] = await tx
        .update(importRuns)
        .set({
          status,
          finishedAt: null,
          nextRunAt: null,
          cursor: { listed: true },
          options: { ...optionsOf(run), actorId: actor.userId, autoStart: true },
          ...(sealed ?? {}),
        })
        .where(and(ownRun(run.workspaceId, run.id), eq(importRuns.status, "completed_with_errors")))
        .returning({ id: importRuns.id });
      if (!requeued) throw new ImportError("not_allowed", run.id);
      await tx
        .update(importItems)
        .set({ status: "listed", errorCode: null })
        .where(and(retryable, eq(importItems.errorCode, "source_invalid")));
      await tx
        .update(importItems)
        .set({ status: "pending", errorCode: null, action: null })
        .where(and(retryable, sql`${importItems.data} is not null`));
      await tx
        .update(importItems)
        .set({ decision: sql`${importItems.decision} || '{"file":"pending"}'::jsonb` })
        .where(failedFiles);
    });
  } catch (error) {
    if (isActiveRunConflict(error)) throw new ImportError("active_run");
    throw error;
  }
}

function canUndo(run: ImportRun): boolean {
  return (
    (run.status === "completed" || run.status === "completed_with_errors" || run.status === "cancelled" || run.status === "failed" || run.status === "undone") &&
    Boolean(run.finishedAt && run.finishedAt.getTime() > Date.now() - UNDO_WINDOW_DAYS * 24 * 60 * 60_000)
  );
}

async function loadUndoable(actor: ImportActor, id: string): Promise<ImportRun> {
  const { run } = await loadRun(actor, id);
  if (!(await undoAccess(actor, jobIdOf(run)))) throw new ImportError("forbidden", id);
  if (!canUndo(run)) throw new ImportError(TERMINAL_STATUSES.includes(run.status) ? "undo_expired" : "not_allowed", id);
  return run;
}

export async function previewImportUndo(actor: ImportActor, id: string): Promise<ImportUndoPreview> {
  return previewUndo(await loadUndoable(actor, id));
}

export async function undoImportRun(actor: ImportActor, id: string): Promise<void> {
  const run = await loadUndoable(actor, id);
  const [unseen] = await db
    .select({ id: importItems.id })
    .from(importItems)
    .where(and(runItems(run), eq(importItems.status, "done"), sql`${importItems.recordId} is not null and ${importItems.undoAction} is null`))
    .limit(1);
  if (unseen) throw new ImportError("preview_required", id);
  await transition(run, [run.status], {
    status: "undoing",
    phase: run.status,
    lastError: null,
    options: { ...optionsOf(run), actorId: actor.userId },
    ...NO_CREDENTIALS,
  });
}

function view(
  run: ImportRun,
  access: ActorAccess,
  counts: ImportCounts,
  names: { jobTitle: string | null; createdByName: string | null },
): ImportRunView {
  const status = run.status;
  const phase = (status === "paused" || status === "needs_auth" ? run.phase : null) as ImportPhase | null;
  const options = optionsOf(run);
  const live = hasLiveCredentials(run);
  return {
    id: run.id,
    source: run.source as ImportSourceKey,
    status,
    phase,
    jobId: jobIdOf(run),
    jobTitle: names.jobTitle,
    createdById: run.createdById,
    createdByName: names.createdByName,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    undoneAt: run.undoneAt?.toISOString() ?? null,
    counts: { ...counts, unreadable: counts.unreadable + Number((run.counts as { unlisted?: number }).unlisted ?? 0) },
    missing: (run.counts as { missing?: ImportMissing[] }).missing ?? [],
    errorCode: run.lastError,
    errorMessage: null,
    hasCredentials: live,
    credentialsExpireAt: live ? run.credentialsExpireAt!.toISOString() : null,
    nextRunAt: run.nextRunAt && run.nextRunAt > new Date() ? run.nextRunAt.toISOString() : null,
    options: {
      triggerAutomations: run.triggerAutomations,
      includeResumes: Boolean(options.includeResumes),
      autoStart: Boolean(options.autoStart),
    },
    can: {
      start: status === "ready" || (status === "draft" && counts.found > 0),
      pause: status === "fetching" || status === "committing" || status === "files",
      resume: Boolean(phase),
      cancel: !TERMINAL_STATUSES.includes(status) && status !== "undoing",
      retry: status === "completed_with_errors" && counts.retryable > 0,
      forgetCredentials: live,
      undo: canUndo(run) && actorHoldsPermission(access, "candidates:delete") && counts.created + counts.linked > 0,
    },
  };
}

export async function getImportRun(actor: ImportActor, id: string): Promise<ImportRunView> {
  const { run, access } = await loadRun(actor, id);
  const [names] = await db
    .select({ jobTitle: jobs.title, createdByName: user.name })
    .from(importRuns)
    .leftJoin(jobs, sql`${jobs.id}::text = ${importRuns.mapping}->>'jobId' and ${jobs.workspaceId} = ${importRuns.workspaceId}`)
    .leftJoin(user, eq(user.id, importRuns.createdById))
    .where(ownRun(actor.workspaceId, id));
  const counts = (await countRuns(actor.workspaceId, [run.id])).get(run.id) ?? EMPTY_COUNTS;
  return view(run, access, counts, names ?? { jobTitle: null, createdByName: null });
}

/** The caller's own recent runs, or everyone's for who manages integrations. */
export async function listImportRuns(actor: ImportActor, limit = 20, offset = 0): Promise<ImportRunView[]> {
  const access = await resolveActorAccess(actor.workspaceId, actor.userId);
  if (!access || !actorHoldsPermission(access, "candidates:edit")) throw new ImportError("forbidden");
  const rows = await db
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.workspaceId, actor.workspaceId),
        actorHoldsPermission(access, "integrations:manage") ? undefined : eq(importRuns.createdById, actor.userId),
      ),
    )
    .orderBy(desc(importRuns.createdAt), desc(importRuns.id))
    .limit(Math.min(Math.max(limit, 1), 50))
    .offset(Math.max(Math.trunc(offset) || 0, 0));
  const views: ImportRunView[] = [];
  for (const row of rows) {
    try {
      views.push(await getImportRun(actor, row.id));
    } catch (error) {
      if (!(error instanceof ImportError)) throw error;
    }
  }
  return views;
}

const FILTERS: Record<ImportItemFilter, SQL | undefined> = {
  all: undefined,
  failed: sql`${importItems.status} = 'failed'`,
  skipped: sql`${importItems.status} = 'skipped'`,
  problems: sql`${importItems.status} in ('failed', 'skipped') and ${importItems.errorCode} is distinct from 'already_in_pipeline' and ${importItems.errorCode} is distinct from 'unreadable'`,
  kept: sql`${importItems.undoAction} = 'keep' and ${importItems.status} <> 'removed'`,
  created: sql`${importItems.status} = 'done' and ${importItems.action} = 'create'`,
  linked: sql`${importItems.status} = 'done' and ${importItems.action} = 'link'`,
};

const rowNumber = sql<number>`(${importItems.decision}->>'row')::int`;

async function itemPage(run: ImportRun, filter: ImportItemFilter, cursor: number | null | undefined, limit: number) {
  const rows = await db
    .select({
      item: importItems,
      row: rowNumber,
      email: sql<string | null>`coalesce(${importItems.candidateEmail}, ${candidates.email})`,
    })
    .from(importItems)
    .leftJoin(candidates, and(eq(candidates.id, importItems.recordId), eq(candidates.workspaceId, run.workspaceId)))
    .where(and(runItems(run), FILTERS[filter], cursor ? gt(rowNumber, cursor) : undefined))
    .orderBy(asc(rowNumber))
    .limit(limit + 1);
  const items: ImportItemView[] = rows.slice(0, limit).map(({ item, row, email }) => ({
    id: item.id,
    row,
    email,
    outcome:
      item.status === "done" ? (item.action === "link" ? "linked" : "created")
      : item.status === "listed" ? "pending"
      : (item.status as ImportItemView["outcome"]),
    reason: item.errorCode,
    reasonMessage: null,
    candidateId: item.recordId,
    undo: item.undoAction ? { action: item.undoAction, reason: item.undoReasonCode, reasonMessage: null } : null,
  }));
  return { items, nextCursor: rows.length > limit ? (items.at(-1)?.row ?? null) : null };
}

export async function listImportItems(
  actor: ImportActor,
  id: string,
  options: { filter?: ImportItemFilter; cursor?: number | null; limit?: number } = {},
): Promise<{ items: ImportItemView[]; nextCursor: number | null }> {
  const { run } = await loadRun(actor, id);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  return itemPage(run, options.filter ?? "all", options.cursor, limit);
}

/** Every record of a run, for the results file. */
export async function exportImportItems(actor: ImportActor, id: string): Promise<ImportItemView[]> {
  const { run } = await loadRun(actor, id);
  const items: ImportItemView[] = [];
  let cursor: number | null = null;
  do {
    const page: { items: ImportItemView[]; nextCursor: number | null } = await itemPage(run, "all", cursor, 2_000);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

/**
 * Every staged record with what committing would do to it, computed from the
 * staged data alone. Mirrors the refusals in `commit.ts`.
 */
function classified(run: ImportRun): SQL {
  const jobId = jobIdOf(run);
  return sql`
    with trashed as materialized (
      select "id", lower("email") as email from "candidates"
      where "workspace_id" = ${run.workspaceId} and "deleted_at" is not null
    ),
    staged as (
      select (i."decision"->>'row')::int as row, i."status", i."candidate_email" as email, i."error_code",
        i."external_id", nullif(i."data"->>'personId', '') as person,
        nullif(trim(i."data"->'values'->>'firstName'), '') as first_name,
        nullif(trim(i."data"->'values'->>'lastName'), '') as last_name
      from "import_items" i where i."workspace_id" = ${run.workspaceId} and i."run_id" = ${run.id}
    ),
    ranked as (
      select s.*, case when s.status = 'pending' then row_number() over (partition by s.status, s.email order by s.row) end as nth
      from staged s
    ),
    matched as (
      select s.*, c."id" as match_id, c."first_name" as match_first, c."last_name" as match_last,
        c."anonymized_at", c."deleted_at", t."id" as trashed_id,
        exists (select 1 from "applications" a where a."workspace_id" = ${run.workspaceId} and a."candidate_id" = c."id"
          and a."job_id" = ${jobId}::uuid and a."status" in ('active', 'hired')) as in_job,
        exists (select 1 from "external_refs" ar
          join "applications" a on a."workspace_id" = ar."workspace_id" and a."id" = ar."record_id"
          where ar."workspace_id" = ${run.workspaceId} and ar."source" = ${run.source} and ar."entity" = 'application'
            and ar."external_id" = (case when s.external_id like 'row:%'
              then coalesce(s.person, encode(sha256(convert_to(s.email, 'UTF8')), 'hex'))
              else s.external_id end) || ':' || ${jobId}) as imported_before
      from ranked s
      left join "external_refs" r on r."workspace_id" = ${run.workspaceId} and r."source" = ${run.source}
        and r."entity" = 'candidate' and r."external_id" = s.person
      left join lateral (
        select "id" from "candidates" where "workspace_id" = ${run.workspaceId} and "deleted_at" is null
          and lower("email") = s.email order by "created_at" limit 1
      ) live on true
      left join "candidates" c on c."workspace_id" = ${run.workspaceId} and c."id" = coalesce(r."record_id", live."id")
      left join lateral (select "id" from trashed where trashed.email = s.email limit 1) t on true
    ),
    classified as (
      select row, email, nullif(concat_ws(' ', first_name, last_name), '') as name,
        case
          when error_code = 'unreadable' then 'unreadable'
          when status = 'failed' then 'invalid'
          when status <> 'pending' then 'unavailable'
          when anonymized_at is not null then 'anonymized'
          when deleted_at is not null or (match_id is null and trashed_id is not null) then 'trashed'
          when imported_before or in_job then 'already_in_job'
          when nth > 1 then 'repeated'
          when match_id is not null then 'existing'
          else 'new'
        end as kind,
        case when status <> 'pending' then error_code end as reason,
        match_id is not null and anonymized_at is null and deleted_at is null
          and lower(concat_ws(' ', first_name, last_name)) <> lower(concat_ws(' ', trim(match_first), trim(match_last))) as name_differs
      from matched
    )`;
}

async function loadPreviewable(actor: ImportActor, id: string): Promise<ImportRun> {
  const { run } = await loadRun(actor, id);
  if (run.status !== "ready" && run.status !== "draft") throw new ImportError("not_allowed", id);
  return run;
}

/** What committing would do, in numbers. */
export async function previewImportRun(actor: ImportActor, id: string): Promise<ImportPreview> {
  const run = await loadPreviewable(actor, id);
  const rows = (await db.execute(sql`
    ${classified(run)}
    select
      count(*)::int as total,
      count(*) filter (where kind = 'new')::int as "newPeople",
      count(*) filter (where kind in ('existing', 'already_in_job'))::int as "existingPeople",
      count(*) filter (where kind = 'already_in_job')::int as "alreadyInJob",
      count(*) filter (where kind in ('trashed', 'anonymized'))::int as trashed,
      count(*) filter (where kind = 'invalid')::int as invalid,
      count(*) filter (where kind = 'unreadable')::int as unreadable,
      count(*) filter (where kind = 'repeated')::int as repeated
    from classified
  `)) as unknown as ImportPreview[];
  const preview = rows[0]!;
  return { ...preview, unreadable: preview.unreadable + Number((run.counts as { unlisted?: number }).unlisted ?? 0) };
}

const PREVIEW_GROUPS: Partial<Record<ImportPreviewFilter, readonly ImportPreviewKind[]>> = {
  add: ["new", "existing"],
  leftOut: ["already_in_job", "trashed", "anonymized", "repeated", "invalid", "unreadable", "unavailable"],
};

/** The same, record by record, so that a person can check before starting. */
export async function listImportPreviewRows(
  actor: ImportActor,
  id: string,
  options: { filter?: ImportPreviewFilter; cursor?: number | null; limit?: number } = {},
): Promise<{ rows: ImportPreviewRow[]; nextCursor: number | null }> {
  const run = await loadPreviewable(actor, id);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const filter = options.filter ?? "all";
  const kinds = filter === "all" ? null : (PREVIEW_GROUPS[filter] ?? [filter]);
  const rows = (await db.execute(sql`
    ${classified(run)}
    select row, email, name, kind, reason, name_differs as "nameDiffers" from classified
    where row > ${options.cursor ?? 0}
      ${kinds ? sql`and kind in (${sql.join(kinds.map((kind) => sql`${kind}`), sql`, `)})` : sql``}
    order by row
    limit ${limit + 1}
  `)) as unknown as Omit<ImportPreviewRow, "reasonMessage">[];
  const page = rows.slice(0, limit).map((row) => ({ ...row, reasonMessage: null }));
  return { rows: page, nextCursor: rows.length > limit ? page.at(-1)!.row : null };
}
