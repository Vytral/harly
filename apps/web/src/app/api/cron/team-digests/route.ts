import { NextResponse, type NextRequest } from "next/server";

import { flushTeamEmails } from "@/features/comms/digest";
import { sweepIntegrationNotices } from "@/features/integrations/health/notices";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "team-digests";
/** Ends before the scheduler gives up at 150 seconds. */
const RUN_BUDGET_MS = 120_000;
const DELIVERY_PAGE = 100;

/** Batches, digests and queued team notices that are due. */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  const deadlineAt = Date.now() + RUN_BUDGET_MS;
  try {
    const { outboxIds, items, dropped } = await flushTeamEmails({ deadlineAt });
    let sent = 0;
    // What the budget leaves behind, the email-outbox job delivers.
    for (let i = 0; i < outboxIds.length && Date.now() < deadlineAt; i += DELIVERY_PAGE) {
      const ids = outboxIds.slice(i, i + DELIVERY_PAGE);
      sent += (await processEmailOutbox({ ids, limit: ids.length, deadlineAt })).sent;
    }
    // Never fails the digests: it logs and returns 0.
    const integrationNotices = await sweepIntegrationNotices().catch(() => 0);
    const counters = { emails: outboxIds.length, items, dropped, sent, integrationNotices };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
