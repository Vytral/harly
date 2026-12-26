import { NextResponse, type NextRequest } from "next/server";
import { asc } from "drizzle-orm";

import { db, signatureEnvelopes } from "@harly/db";

import { claimEnvelope, dueEnvelopeCondition, reconcileEnvelope } from "@/lib/esign/reconcile";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "esign-reconciliation";
const BATCH_SIZE = 50;

export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const now = new Date();
    const candidates = await db
      .select()
      .from(signatureEnvelopes)
      .where(dueEnvelopeCondition(now))
      .orderBy(asc(signatureEnvelopes.nextReconcileAt))
      .limit(BATCH_SIZE);
    const claimed = [] as typeof candidates;
    for (const envelope of candidates) {
      if (await claimEnvelope(envelope, now)) claimed.push(envelope);
    }
    const results = [] as Array<"succeeded" | "failed">;
    for (const envelope of claimed) {
      results.push(await reconcileEnvelope(envelope));
    }
    const counters = {
      claimed: claimed.length,
      succeeded: results.filter((r) => r === "succeeded").length,
      failed: results.filter((r) => r === "failed").length,
    };
    await run.finish(counters.failed > 0 ? "failed" : "succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
