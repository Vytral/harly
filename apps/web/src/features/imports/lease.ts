import "server-only";

import { and, eq } from "drizzle-orm";

import { importRuns, type ImportRun, type ImportRunStatus } from "@harly/db";

import type { Tx } from "@/features/candidates/lifecycle/contract";

/** Another worker took the run over, or somebody paused or cancelled it. */
export class LeaseLost extends Error {}

/**
 * Locks the run for the rest of the transaction, so pause, cancel and "forget"
 * wait for this write and nothing is written once they have returned.
 */
export async function lockRun(
  tx: Tx,
  runId: string,
  worker: string,
  status: ImportRunStatus,
): Promise<ImportRun> {
  const [run] = await tx
    .select()
    .from(importRuns)
    .where(and(eq(importRuns.id, runId), eq(importRuns.lockedBy, worker), eq(importRuns.status, status)))
    .for("no key update");
  if (!run) throw new LeaseLost();
  return run;
}
