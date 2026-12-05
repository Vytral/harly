import { NextResponse, type NextRequest } from "next/server";

import { authorizeCron } from "@/server/cron-auth";
import { dispatchDomainEventOutbox } from "@/server/events/outbox";
import { recoverWebhookDeliveries } from "@/server/webhooks/recover";
import { dispatchWorkflowEventsFromOutbox } from "@/features/automations/dispatch";
import { startCronRun } from "@/server/cron-runs";
import { assertNotDemo, DemoActionDisabledError } from "@/features/demo/assert-not-demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "domain-events";

/**
 * Recover what a crash between commit and emit would lose: realtime
 * notifications that were committed but not acknowledged, workflow runs, and
 * webhook deliveries (rebuilt from the event log).
 */
export async function POST(request: NextRequest) {
  try {
    assertNotDemo();
  } catch (error) {
    if (error instanceof DemoActionDisabledError) {
      return NextResponse.json({ ok: false, error: error.message, code: error.code }, { status: 403 });
    }
    throw error;
  }
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const result = await dispatchDomainEventOutbox();
    const automations = await dispatchWorkflowEventsFromOutbox();
    const webhooks = await recoverWebhookDeliveries();
    const counters = { ...result, automations, webhookDeliveriesRecovered: webhooks.created };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
