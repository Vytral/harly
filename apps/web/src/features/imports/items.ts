import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, importItems, type ImportRun } from "@harly/db";

import type { Tx } from "@/features/candidates/lifecycle/contract";

import type { ItemData } from "./commit";
import { importRowSchema, INVALID_ROW_CODES } from "./rows";
import type { SourcePerson } from "./sources/types";
import type { ImportCounts } from "./types";

/** What a fetched or uploaded record becomes before it is committed. */
export function stagedItem(run: ImportRun, person: SourcePerson, rowNumber: number) {
  const base = {
    workspaceId: run.workspaceId,
    runId: run.id,
    entity: "candidate",
    externalId: person.externalId,
    decision: { row: rowNumber },
  };
  if (!person.values) return { ...base, status: "skipped", errorCode: "unreadable", data: null, candidateEmail: null };
  const parsed = importRowSchema.safeParse(person.values);
  const data: ItemData = { values: person.values, personId: person.personId };
  return {
    ...base,
    status: parsed.success ? "pending" : "failed",
    errorCode: parsed.success ? null : (parsed.error.issues[0]?.message ?? "invalidRow"),
    // A refused row keeps only its name, so that the preview can point at it.
    data: (parsed.success
      ? data
      : { values: { firstName: person.values.firstName ?? "", lastName: person.values.lastName ?? "" }, personId: "" }) as unknown as Record<string, unknown>,
    candidateEmail: person.values.email?.trim().toLowerCase() || null,
  };
}

export async function stageItems(executor: Tx | typeof db, items: ReturnType<typeof stagedItem>[]) {
  if (items.length === 0) return;
  // A page that moved under the reader repeats records; the first one stands.
  // Postgres takes 65,535 parameters in one statement.
  for (let at = 0; at < items.length; at += 1_000) {
    await executor.insert(importItems).values(items.slice(at, at + 1_000)).onConflictDoNothing();
  }
}

export const runItems = (run: Pick<ImportRun, "id" | "workspaceId">) =>
  and(eq(importItems.workspaceId, run.workspaceId), eq(importItems.runId, run.id));

/** Per run, from the items: ids and outcomes outlive the staged data. */
export async function countRuns(
  workspaceId: string,
  runIds: string[],
  executor: Tx | typeof db = db,
): Promise<Map<string, ImportCounts>> {
  const result = new Map<string, ImportCounts>();
  if (runIds.length === 0) return result;
  const count = (condition: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${condition})::int`;
  const { status, action, errorCode, decision, undoAction } = importItems;
  const rows = await executor
    .select({
      runId: importItems.runId,
      found: sql<number>`count(*)::int`,
      pending: count(sql`${status} in ('listed', 'pending')`),
      created: count(sql`${status} = 'done' and ${action} = 'create'`),
      linked: count(sql`${status} = 'done' and ${action} = 'link'`),
      skipped: count(sql`${status} = 'skipped' and ${errorCode} is distinct from 'unreadable'`),
      alreadyInPipeline: count(sql`${status} = 'skipped' and ${errorCode} = 'already_in_pipeline'`),
      failed: count(sql`${status} = 'failed'`),
      unreadable: count(sql`${errorCode} = 'unreadable'`),
      filesPending: count(sql`${decision}->>'file' = 'pending'`),
      filesAdded: count(sql`${decision}->>'file' = 'done'`),
      filesFailed: count(sql`${decision}->>'file' = 'failed'`),
      removed: count(sql`${status} = 'removed'`),
      kept: count(sql`${status} <> 'removed' and ${undoAction} = 'keep'`),
      retryable: count(sql`${decision}->>'file' = 'failed' or (${status} = 'failed'
        and ((${importItems.data} is not null and coalesce(${errorCode}, '') not in (${sql.join(INVALID_ROW_CODES.map((code) => sql`${code}`), sql`, `)}))
          or ${errorCode} = 'source_invalid'))`),
    })
    .from(importItems)
    .where(and(eq(importItems.workspaceId, workspaceId), sql`${importItems.runId} in (${sql.join(runIds.map((id) => sql`${id}`), sql`, `)})`))
    .groupBy(importItems.runId);
  for (const { runId, ...counts } of rows) result.set(runId, counts);
  return result;
}

export const EMPTY_COUNTS: ImportCounts = {
  found: 0,
  pending: 0,
  created: 0,
  linked: 0,
  skipped: 0,
  alreadyInPipeline: 0,
  failed: 0,
  unreadable: 0,
  filesPending: 0,
  filesAdded: 0,
  filesFailed: 0,
  removed: 0,
  kept: 0,
  retryable: 0,
};

/** The counts of one run, with the listed records that had no id. */
export async function countsOf(run: ImportRun, executor: Tx | typeof db = db): Promise<ImportCounts> {
  const counts = (await countRuns(run.workspaceId, [run.id], executor)).get(run.id) ?? EMPTY_COUNTS;
  const unlisted = Number((run.counts as { unlisted?: number }).unlisted ?? 0);
  return { ...counts, unreadable: counts.unreadable + unlisted };
}
