import { NextResponse, type NextRequest } from "next/server";

import { closeExpiredJobs } from "@/features/jobs/lifecycle";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "job-expiry";

/**
 * Closes open jobs whose apply-until date has passed (reason `expired`) and
 * tells the hiring team. Without it an expired job would stay "Open" in the
 * dashboard even though the career page already hides it.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const result = await closeExpiredJobs();
    await run.finish("succeeded", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
