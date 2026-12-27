import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { db, workflowDefinitions } from "@harly/db";

import { TIME_TRIGGER_SOURCES } from "./sources";

/**
 * `time_activated_at` is the line a workflow does not look behind: a time
 * trigger only acts on moments after it, and an event trigger only on events
 * after it. It moves when the workflow starts listening to something new.
 */
export function activationOnResume() {
  return {
    timeActivatedAt: sql`now()`,
    nextScanAt: sql`case when ${inArray(workflowDefinitions.triggerEvent, [...TIME_TRIGGER_SOURCES])} then now() end`,
  };
}

/** A workspace pause is a pause too: nothing that came due meanwhile is replayed. */
export async function reactivateTimeWorkflows(database: typeof db, workspaceId: string): Promise<void> {
  await database
    .update(workflowDefinitions)
    .set({ timeActivatedAt: sql`now()` })
    .where(
      and(
        eq(workflowDefinitions.workspaceId, workspaceId),
        inArray(workflowDefinitions.triggerEvent, [...TIME_TRIGGER_SOURCES]),
      ),
    );
}
