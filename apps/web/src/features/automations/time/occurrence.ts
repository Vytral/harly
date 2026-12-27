import "server-only";

import type { db } from "@harly/db";

import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { dueRowsSql, toDueRow } from "./sources";

/**
 * Whether what a time run was started for is still so: the candidate is still
 * in the stage, the interview still at that time, and so on. Always true for a
 * run a domain event started.
 */
export async function occurrenceStillHolds(
  database: typeof db,
  run: { workspaceId: string; triggerEvent: string; definitionSnapshot: unknown; sourceEventId: string | null },
  now = new Date(),
): Promise<boolean> {
  const schedule = TRIGGER_ENTRIES.get(run.triggerEvent)?.schedule;
  const prefix = `time:${run.triggerEvent}:`;
  if (!schedule || !run.sourceEventId?.startsWith(prefix)) return true;
  const [recordId, occurrence] = run.sourceEventId.slice(prefix.length).split(":");
  const snapshot = run.definitionSnapshot as { trigger?: { filter?: Record<string, unknown> } } | null;
  const query = dueRowsSql(
    {
      workspaceId: run.workspaceId,
      trigger: run.triggerEvent,
      schedule,
      filter: snapshot?.trigger?.filter ?? {},
      from: null,
      until: now,
      now,
      recordId,
    },
    5,
  );
  if (!query) return true;
  const rows = (await database.execute(query)) as unknown as Record<string, unknown>[];
  return rows.map(toDueRow).some((row) => row.occurrence === occurrence);
}
