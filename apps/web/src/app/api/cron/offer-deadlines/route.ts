import { NextResponse, type NextRequest } from "next/server";

import {
  expireDueOffers,
  remindCandidatesAboutOffers,
  warnExpiringOffers,
} from "@/features/offers/deadlines";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "offer-deadlines";

/**
 * Offer deadlines: expire sent offers whose respond-by date passed, warn the
 * hiring team 48 hours before, and remind candidates on the workspace cadence.
 * Expiry runs first so a reminder never goes out for an offer that just lapsed.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const now = new Date();
    const expired = await expireDueOffers(now);
    const warned = await warnExpiringOffers(now);
    const reminded = await remindCandidatesAboutOffers(now);
    const counters = { expired, warned, reminded };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
