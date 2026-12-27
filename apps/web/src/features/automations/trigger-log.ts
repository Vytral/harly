import "server-only";

import { eq, lt, inArray } from "drizzle-orm";

import { db, workflowTriggerLog, workspaceSettings, type WorkflowTriggerLogRow } from "@harly/db";

/**
 * Why a workflow did not act on a record. Ids only, one row per workflow,
 * record, reason and day in the workspace's time zone.
 */

export const TRIGGER_LOG_DAYS = 30;

export type TriggerSkip = {
  workflowId: string;
  triggerEvent: string;
  reason: WorkflowTriggerLogRow["reason"];
  applicationId: string | null;
  candidateId: string | null;
  filterKey?: string;
  sourceEventId?: string | null;
};

export async function workspaceDay(database: typeof db, workspaceId: string, now: Date): Promise<string> {
  const [row] = await database
    .select({ timeZone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  try {
    return format(row?.timeZone || "UTC");
  } catch {
    return format("UTC");
  }
}

export async function logTriggerSkips(
  database: typeof db,
  workspaceId: string,
  skips: readonly TriggerSkip[],
  now = new Date(),
): Promise<void> {
  // A record nobody can be asked about later is not worth a row.
  const rows = skips.filter((skip) => skip.applicationId || skip.candidateId);
  if (rows.length === 0) return;
  const occurredOn = await workspaceDay(database, workspaceId, now);
  await database
    .insert(workflowTriggerLog)
    .values(rows.map((skip) => ({ ...skip, workspaceId, occurredOn, createdAt: now })))
    .onConflictDoNothing();
}

export async function pruneTriggerLog(input: { database?: typeof db; now?: Date; limit?: number } = {}): Promise<number> {
  const database = input.database ?? db;
  const cutoff = new Date((input.now ?? new Date()).getTime() - TRIGGER_LOG_DAYS * 86_400_000);
  const expired = database
    .select({ id: workflowTriggerLog.id })
    .from(workflowTriggerLog)
    .where(lt(workflowTriggerLog.createdAt, cutoff))
    .orderBy(workflowTriggerLog.createdAt)
    .limit(input.limit ?? 1_000);
  const deleted = await database
    .delete(workflowTriggerLog)
    .where(inArray(workflowTriggerLog.id, expired))
    .returning({ id: workflowTriggerLog.id });
  return deleted.length;
}
