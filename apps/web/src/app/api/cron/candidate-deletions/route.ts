import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { db, dsarRequests } from "@harly/db";
import { and, eq } from "drizzle-orm";
import { permanentlyDeleteCandidate } from "@/features/candidates/data";
import {
  claimDueCandidateDeletionJobs,
  markCandidateDeletionBlocked,
  markCandidateDeletionCompleted,
  markCandidateDeletionFailed,
  releaseCandidateDeletionJobs,
} from "@/features/candidates/deletion-jobs";
import { linkOutboxBacklog } from "@/features/comms/log-backfill";
import { backfillCandidateActivity } from "@/features/filters/backfill";
import { refreshCandidateSearchText } from "@/features/search/search-text";
import { createLogger } from "@/lib/logger";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "candidate-deletions";
const BATCH_SIZE = 25;
// Claimed jobs are leased for ten minutes. Slow storage must not stretch a run
// past that: no job starts after this, and the rest wait for the next run.
const RUN_BUDGET_MS = 60_000;
const log = createLogger("cron-candidate-deletions");

/** Retries candidate erasures that outlived the original request/process. */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  const workerId = `${CRON_KEY}:${randomUUID()}`;

  try {
    const claimed = await claimDueCandidateDeletionJobs({
      workerId,
      limit: BATCH_SIZE,
    });
    let succeeded = 0;
    let failed = 0;
    let blocked = 0;

    const deadline = Date.now() + RUN_BUDGET_MS;
    let deferred = 0;
    for (const [index, job] of claimed.entries()) {
      if (index > 0 && Date.now() >= deadline) {
        const rest = claimed.slice(index).map((entry) => entry.id);
        await releaseCandidateDeletionJobs(rest, workerId);
        deferred = rest.length;
        break;
      }
      if (!job.candidateId) {
        await markCandidateDeletionCompleted(job.id, undefined, workerId);
        succeeded += 1;
        continue;
      }

      const result = await permanentlyDeleteCandidate(
        job.candidateId,
        job.requestedBy ?? "system",
        job.workspaceId,
      );
      if (result.ok) {
        await markCandidateDeletionCompleted(job.id, result.stats, workerId);
        succeeded += 1;
      } else if ("legalHold" in result && result.legalHold) {
        await markCandidateDeletionBlocked(job.id, result.error, workerId);
        if (job.requestId) {
          await db
            .update(dsarRequests)
            .set({
              status: "blocked",
              blockedReason: result.error,
              blockedBy: job.requestedBy ?? "system",
              blockedAt: new Date(),
              reviewDueAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
              notes: `Erasure blocked: ${result.error}`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(dsarRequests.id, job.requestId),
                eq(dsarRequests.workspaceId, job.workspaceId),
              ),
            );
        }
        blocked += 1;
      } else {
        await markCandidateDeletionFailed(job.id, result.error, workerId);
        failed += 1;
      }
    }

    const emailsLinked = await linkOutboxBacklog().catch((error) => {
      log.error({ error }, "communications log backfill failed");
      return 0;
    });

    // Left out of the counters on failure, so the next run looks back further.
    const searchTextUpdated = await refreshCandidateSearchText(CRON_KEY).catch((error) => {
      log.error({ error }, "candidate search text refresh failed");
      return undefined;
    });

    // Upgrade backfill, a few thousand rows per run. After the search text, which
    // fills the activity date of the rows it writes; a failure must not fail erasures.
    const activityBackfilled = await backfillCandidateActivity().catch((error) => {
      log.error({ error }, "candidate activity backfill failed");
      return 0;
    });

    const counters = { claimed: claimed.length, succeeded, failed, blocked, deferred, activityBackfilled, emailsLinked, searchTextUpdated };
    await run.finish(failed > 0 ? "failed" : "succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
