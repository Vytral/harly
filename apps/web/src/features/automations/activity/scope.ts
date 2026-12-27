import "server-only";

import { and, eq } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, workflowRuns, type WorkflowRun } from "@harly/db";

import type { WorkspaceSearchActor } from "@/features/search/scope";

import { retryRefused } from "./retry";
import { resolveRunSubjects } from "./subjects";

/** The runs about a record outside the actor's access. */
export async function restrictedRunIds(actor: WorkspaceSearchActor, runs: WorkflowRun[]): Promise<Set<string>> {
  const subjects = await resolveRunSubjects(actor, runs);
  return new Set(runs.filter((run) => subjects.get(run.id)!.subject.kind === "restricted").map((run) => run.id));
}

/** Acting on a run acts on its record, so it takes access to that record. */
export async function assertRunInScope(actor: WorkspaceSearchActor, runId: string): Promise<void> {
  const rows = await db
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, actor.workspaceId), eq(workflowRuns.id, runId)))
    .limit(1);
  if (rows.length === 0) throw ApiError.notFound("Run not found.");
  if ((await restrictedRunIds(actor, rows)).size > 0) throw await retryRefused("outsideAccess");
}
