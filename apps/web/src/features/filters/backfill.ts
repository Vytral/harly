import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

const BATCH = 500;
const MAX_BATCHES = 20;

/** What `last_activity_at` says of a row written before it existed; refers to `candidates`. */
export const RECORDED_ACTIVITY = sql.raw(`greatest(
  candidates.updated_at,
  (select max(a.applied_at) from applications a
    where a.candidate_id = candidates.id and a.workspace_id = candidates.workspace_id)
)`);

/**
 * Fills `candidates.last_activity_at` for rows written before it existed, in
 * short statements a cron can stop anywhere and resume. Already-filled rows are
 * never touched, and `updated_at` is left alone.
 */
export async function backfillCandidateActivity(
  { batch = BATCH, maxBatches = MAX_BATCHES }: { batch?: number; maxBatches?: number } = {},
): Promise<number> {
  let filled = 0;
  for (let run = 0; run < maxBatches; run += 1) {
    const rows = await db.execute(sql`
      with pending as (
        select c.id from organization o
        cross join lateral (
          select id from candidates
          where workspace_id = o.id and deleted_at is null and last_activity_at is null
          limit ${batch}
          for update skip locked
        ) c
        limit ${batch}
      )
      update candidates set last_activity_at = ${RECORDED_ACTIVITY}
      from pending
      where candidates.id = pending.id and candidates.last_activity_at is null
      returning candidates.id
    `);
    filled += rows.length;
    if (rows.length < batch) break;
  }
  return filled;
}
