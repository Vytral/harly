import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

/**
 * A scheduled job that has a route and a slot in the scheduler but no work yet.
 * It authenticates, locks and records its run like every other job.
 */
export function idleCronRoute(job: string) {
  return async function POST(request: NextRequest) {
    const auth = await authorizeCron(request, job);
    if (!auth.ok) return auth.response;
    const run = startCronRun(job);
    try {
      await run.finish("succeeded");
      return NextResponse.json({ ok: true });
    } catch (error) {
      await run.finish("failed", {}, error);
      throw error;
    } finally {
      await auth.release();
    }
  };
}
