import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";

import { db, importRuns } from "@harly/db";

import { actorHoldsPermission, resolveActorAccess } from "@/features/workspaces/actor-access";

import { ImportError } from "./errors";
import { getImportRun, type ImportActor } from "./service";
import type { ImportRunView } from "./types";

/**
 * Imports as REST and MCP report them: where each run stands, in counts and
 * codes. No file, no source credential and nothing about the people imported.
 */
export function presentImport(run: ImportRunView) {
  const { id, source, status, phase, jobId, createdById, createdAt, startedAt, finishedAt, undoneAt, counts, errorCode, missing } = run;
  return { id, source, status, phase, jobId, createdById, createdAt, startedAt, finishedAt, undoneAt, counts, errorCode, missing };
}

/** The caller's own runs, or everyone's for who manages integrations; newest first. */
export async function pageImports(
  actor: ImportActor,
  page: { limit: number; cursor?: { createdAt: string; id: string } | null },
): Promise<{ items: ImportRunView[]; next: { createdAt: string; id: string } | null }> {
  const access = await resolveActorAccess(actor.workspaceId, actor.userId);
  if (!access || !actorHoldsPermission(access, "candidates:edit")) throw new ImportError("forbidden");
  // Milliseconds, as the cursor carries them.
  const createdAt = sql`date_trunc('milliseconds', ${importRuns.createdAt})`;
  const rows = await db
    .select({ id: importRuns.id, createdAt: importRuns.createdAt })
    .from(importRuns)
    .where(
      and(
        eq(importRuns.workspaceId, actor.workspaceId),
        actorHoldsPermission(access, "integrations:manage") ? undefined : eq(importRuns.createdById, actor.userId),
        page.cursor
          ? sql`(${createdAt}, ${importRuns.id}) < (${page.cursor.createdAt}::timestamptz, ${page.cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(sql`${createdAt} desc`, desc(importRuns.id))
    .limit(page.limit + 1);
  const items: ImportRunView[] = [];
  for (const row of rows.slice(0, page.limit)) {
    try {
      items.push(await getImportRun(actor, row.id));
    } catch (error) {
      // A run into a job the caller cannot put people into is not theirs to see.
      if (!(error instanceof ImportError)) throw error;
    }
  }
  const last = rows.length > page.limit ? rows[page.limit - 1]! : null;
  return { items, next: last ? { createdAt: last.createdAt.toISOString(), id: last.id } : null };
}
