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
// The scheduler gives a run 30 s, and one candidate can take seconds on a large
// workspace. Past this, the rest of the batch waits for the next run.
const CANDIDATE_BUDGET_MS = 20_000;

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
    // Searched once for the whole run: each search reads entire tables.
    const payloads = await findCandidatePayloads(
      [...due, ...unfinished].map(({ id, workspaceId }) => ({ candidateId: id, workspaceId })),
    );
    let anonymized = 0;
    let skipped = 0;
    let failed = 0;
    for (const [index, candidate] of due.entries()) {
      // Always one, so a slow search can never stall the backlog for good.
      if (index > 0 && Date.now() >= deadline) break;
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
    let cleaned = 0;
    for (const [index, candidate] of unfinished.entries()) {
      if (index > 0 && Date.now() >= deadline) break;
      const outcome = await cleanAnonymizedCandidate(
        candidate.id,
        candidate.workspaceId,
        payloads.get(candidate.id),
      );
      if (outcome === "cleaned") cleaned += 1;
      else if (outcome === "busy") skipped += 1;
      else failed += 1;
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
