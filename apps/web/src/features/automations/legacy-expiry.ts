import "server-only";

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";

import { db, workflowRuns } from "@harly/db";

/** Run error of a legacy run that was never finished in time; the views translate it. */
export const RUN_EXPIRED_CODE = "RUN_EXPIRED";

/**
 * How long a run of the legacy engine may stay unfinished. Nothing it does on
 * purpose takes this long: it has no waiting steps, a retry comes after a
 * minute and the longest rejection hold is a day. Three days covers a scheduler
 * that was down over a weekend. 0.6 could leave such runs behind for months,
 * and finishing them now would write to candidates about old news.
 */
export const LEGACY_RUN_MAX_AGE_MS = 72 * 3_600_000;

const RUN_LEASE_MS = 5 * 60_000;
const RETRIED_PREFIX = "retried:";

/** Marks a legacy run a person asked to run again: its age counts from then. */
export const retriedMarker = (at = new Date()) => `${RETRIED_PREFIX}${at.toISOString()}`;

/**
 * Ends, without running any step, the legacy runs that are too old. Run before
 * the due queue is read. A run somebody holds right now is left alone.
 */
export async function expireLegacyRuns(database: typeof db = db): Promise<number> {
  const now = Date.now();
  const since = sql`coalesce(substring(${workflowRuns.retryNodeId} from ${`^${RETRIED_PREFIX}(.+)$`})::timestamptz, ${workflowRuns.startedAt})`;
  const ended = await database
    .update(workflowRuns)
    .set({
      status: sql`case when ${workflowRuns.cancelRequestedAt} is null then 'failed' else 'cancelled' end::workflow_run_status`,
      error: sql`case when ${workflowRuns.cancelRequestedAt} is null then ${RUN_EXPIRED_CODE} end`,
      cancelledAt: sql`case when ${workflowRuns.cancelRequestedAt} is not null then clock_timestamp() end`,
      finishedAt: sql`clock_timestamp()`,
      lockedAt: null,
      lockedBy: null,
      heartbeatAt: null,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(workflowRuns.engineVersion, 1),
        eq(workflowRuns.status, "running"),
        sql`${since} < ${new Date(now - LEGACY_RUN_MAX_AGE_MS).toISOString()}::timestamptz`,
        or(isNull(workflowRuns.lockedAt), lt(workflowRuns.lockedAt, new Date(now - RUN_LEASE_MS))),
      ),
    )
    .returning({ id: workflowRuns.id });
  return ended.length;
}
