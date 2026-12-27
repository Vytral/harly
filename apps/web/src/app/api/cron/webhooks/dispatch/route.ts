import { NextResponse, type NextRequest } from "next/server";

import { dispatchDueWebhooks } from "@/server/webhooks/dispatch";
import { maintainWebhooks } from "@/server/webhooks/maintenance";
import { dispatchDueSlack, purgeOldSlackDeliveries } from "@/server/notify/slack";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
// Never cache , this mutates delivery state.
export const dynamic = "force-dynamic";

/**
 * Webhook and Slack retry dispatcher. Workflow runs have their own scheduler so
 * webhook delivery latency and automation graph execution cannot starve each other.
 *
 * Webhooks and Slack run side by side, each within its own time budget, so a
 * slow Slack cannot delay webhooks and the route ends before the scheduler's
 * 30 s timeout. A failure in one step does not skip the others.
 *
 * Auth: `CRON_SECRET` via `Authorization: Bearer <secret>` only. If
 * `CRON_SECRET` is unset the route is disabled to avoid an unauthenticated
 * trigger in production. A single run per schedule is enforced across replicas
 * via a PostgreSQL advisory lock.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authorizeCron(request, "webhooks-dispatch");
  if (!auth.ok) return auth.response;
  const run = startCronRun("webhooks-dispatch");
  try {
    const errors: unknown[] = [];
    const report = (error: unknown) => {
      errors.push(error);
      return undefined;
    };
    // Every step settles before the lock is released below.
    const [summary, slack] = await Promise.all([
      dispatchDueWebhooks().catch(report),
      dispatchDueSlack().catch(report),
    ]);
    const slackDeliveriesPurged = await purgeOldSlackDeliveries().catch(report);
    const webhookMaintenance = await maintainWebhooks().catch(report);
    const counters = {
      ...summary,
      webhookMaintenance,
      slack,
      slackDeliveriesPurged,
    };
    if (errors.length > 0) {
      const error = errors.length === 1
        ? errors[0]
        : new AggregateError(errors, errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; "));
      await run.finish("failed", counters, error);
      throw error;
    }
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } finally {
    await auth.release();
  }
}
