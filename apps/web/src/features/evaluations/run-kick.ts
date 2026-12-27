import "server-only";

import { randomUUID } from "node:crypto";

import { after } from "next/server";

import { createLogger } from "@/lib/logger";

import { processEvaluationRuns } from "./run-worker";

const log = createLogger("evaluation-runs");

/**
 * Start on a run as soon as the response is sent, instead of waiting for the
 * next cron tick. Short enough for a Workers `waitUntil`; the cron does the rest.
 */
export function kickEvaluationRuns(): void {
  try {
    after(() =>
      processEvaluationRuns({ workerId: `kick:${randomUUID()}`, claimForMs: 15_000, maxItems: 25, slots: 4 }).catch(
        (error) => log.error({ error: error instanceof Error ? error.name : "unknown" }, "run kick failed"),
      ),
    );
  } catch {
    // Outside a request (a script or a test) there is nothing to run after.
  }
}
