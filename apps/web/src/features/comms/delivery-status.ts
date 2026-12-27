import "server-only";

import { and, eq, gt, inArray } from "drizzle-orm";

import { cronRuns, db } from "@harly/db";

import type { CommsDatabase } from "./decide";

/** The scheduler job that sends batches and digests. */
export const TEAM_DIGEST_JOB = "team-digests";
/** `email-outbox` sends them too when the job above is not running. */
const FLUSHING_JOBS = [TEAM_DIGEST_JOB, "email-outbox"];
const RECENT_MS = 30 * 60_000;

async function succeeded(
  jobs: readonly string[],
  since: Date | null,
  database: CommsDatabase,
): Promise<boolean> {
  const rows = await (database as typeof db)
    .select({ job: cronRuns.job })
    .from(cronRuns)
    .where(
      and(
        inArray(cronRuns.job, [...jobs]),
        eq(cronRuns.status, "succeeded"),
        since ? gt(cronRuns.createdAt, since) : undefined,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

const recently = (now: Date) => new Date(now.getTime() - RECENT_MS);

export async function teamEmailDeliveryStatus(
  now: Date = new Date(),
  database: CommsDatabase = db,
): Promise<{ scheduled: boolean; everScheduled: boolean }> {
  const scheduled = await succeeded([TEAM_DIGEST_JOB], recently(now), database);
  return {
    scheduled,
    everScheduled: scheduled || (await succeeded([TEAM_DIGEST_JOB], null, database)),
  };
}

/**
 * Whether anything will come for mail held back. With no scheduler at all it
 * must not be held: it would never leave.
 */
export function canHoldTeamEmail(
  now: Date = new Date(),
  database: CommsDatabase = db,
): Promise<boolean> {
  return succeeded(FLUSHING_JOBS, recently(now), database);
}
