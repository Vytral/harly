import { NextResponse, type NextRequest } from "next/server";

import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
  findDueCandidatesForRetention,
} from "@/features/candidates/retention";
import { findCandidatePayloads } from "@/features/candidates/retention-copies";
import { authorizeCron } from "@/server/cron-auth";
import { pruneDomainEventOutbox } from "@/server/events/outbox";
import { db } from "@harly/db";
import { sql } from "drizzle-orm";
import { startCronRun } from "@/server/cron-runs";
import { purgeExpiredSignatureDataGlobally } from "@/lib/esign/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "retention-enforcement";
const BATCH_SIZE = 25;
// The scheduler gives a run 30 s. Past this, what is left waits for the next
// run.
const CANDIDATE_BUDGET_MS = 20_000;
// Finding the copies of a group reads whole tables, so it takes long on a large
// installation however few are in the group.
const GROUP_SIZE = 10;

export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  const deadline = Date.now() + CANDIDATE_BUDGET_MS;
  try {
    const domainEventsPruned = await pruneDomainEventOutbox();
    const auditLogsPruned = await pruneExpiredAuditLogs();
    const signatureDataPruned = await purgeExpiredSignatureDataGlobally();
    const due = await findDueCandidatesForRetention(BATCH_SIZE);
    // Finish anonymizations made before every copy of the data was covered.
    const unfinished = await findAnonymizedCandidatesToClean(BATCH_SIZE);
    // Both queues take turns, so neither waits for the other to empty.
    const queue = Array.from({ length: Math.max(due.length, unfinished.length) }, (_, i) => [
      ...(due[i] ? [{ ...due[i], unfinished: false }] : []),
      ...(unfinished[i] ? [{ ...unfinished[i], thresholdMonths: 0, unfinished: true }] : []),
    ]).flat();
    let anonymized = 0;
    let cleaned = 0;
    let skipped = 0;
    let failed = 0;
    // One of each queue is always taken, so a slow search can never stall either.
    const first = new Set([queue.findIndex((c) => !c.unfinished), queue.findIndex((c) => c.unfinished)]);
    let lastGroupMs = 0;
    for (let start = 0; start < queue.length; start += GROUP_SIZE) {
      // Not worth a search that would leave no time for its candidates.
      if (start > 0 && Date.now() + lastGroupMs >= deadline) break;
      const began = Date.now();
      const group = queue.slice(start, start + GROUP_SIZE);
      const payloads = await findCandidatePayloads(
        group.map(({ id, workspaceId }) => ({ candidateId: id, workspaceId })),
      );
      for (const [index, candidate] of group.entries()) {
        if (Date.now() >= deadline && !first.has(start + index)) continue;
        if (candidate.unfinished) {
          const outcome = await cleanAnonymizedCandidate(
            candidate.id,
            candidate.workspaceId,
            payloads.get(candidate.id),
          );
          if (outcome === "cleaned") cleaned += 1;
          else if (outcome === "busy") skipped += 1;
          else failed += 1;
        } else {
          const outcome = await anonymizeCandidateForRetention(
            candidate.id,
            candidate.workspaceId,
            candidate.thresholdMonths,
            payloads.get(candidate.id),
          );
          if (outcome === "anonymized") anonymized += 1;
          else if (outcome === "failed") failed += 1;
          else skipped += 1;
        }
      }
      lastGroupMs = Date.now() - began;
    }
    const counters = {
      due: due.length,
      anonymized,
      cleaned,
      skipped,
      failed,
      domainEventsPruned,
      auditLogsPruned,
      signatureDataPruned,
    };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}

async function pruneExpiredAuditLogs() {
  // Never delete the most recent 12 months, even if a bad setting reaches the
  // database. Critical entries are retained for the configured window too;
  // they are compliance evidence, not operational noise.
  const result = await db.execute(sql`
    delete from "audit_logs" a
    using "workspace_settings" s
    where a."workspace_id" = s."organization_id"
      and a."created_at" < now() - (greatest(s."audit_log_retention_months", 12)::text || ' months')::interval
    returning a."id"
  `);
  return result.length;
}
