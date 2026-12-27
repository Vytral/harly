"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";


import { kickEvaluationRuns } from "./run-kick";
import { cancelRun, estimateRun, listRunProblems, listRuns, pauseRun, resumeRun, startRun } from "./runs";
import type { RunActionResult } from "./run-types";

/**
 * Server actions for the run card and for any screen that offers a
 * re-evaluation, such as publishing criteria. Permission and job scope are
 * checked by each service function.
 */

const id = z.uuid();
const options = z.object({ includeClosed: z.boolean().optional() });

const invalid = { ok: false, reason: "not_found" } as const;

export async function estimateEvaluationRunAction(jobId: string, input: { includeClosed?: boolean } = {}) {
  if (!id.safeParse(jobId).success) return invalid;
  return estimateRun(jobId, options.parse(input));
}

export async function startEvaluationRunAction(jobId: string, input: { includeClosed?: boolean } = {}) {
  if (!id.safeParse(jobId).success) return invalid;
  const { includeClosed } = options.parse(input);
  const started = await startRun(jobId, { includeClosed });
  if (started.ok) {
    kickEvaluationRuns();
    revalidatePath(`/dashboard/jobs/${jobId}`);
  }
  return started;
}

async function control(runId: string, change: (runId: string) => Promise<RunActionResult>) {
  if (!id.safeParse(runId).success) return invalid;
  return change(runId);
}

export async function pauseEvaluationRunAction(runId: string) {
  return control(runId, pauseRun);
}

export async function resumeEvaluationRunAction(runId: string) {
  const resumed = await control(runId, resumeRun);
  if (resumed.ok) kickEvaluationRuns();
  return resumed;
}

export async function cancelEvaluationRunAction(runId: string) {
  return control(runId, cancelRun);
}

export async function listEvaluationRunsAction(jobId: string) {
  if (!id.safeParse(jobId).success) return invalid;
  return listRuns(jobId);
}

export async function listEvaluationRunProblemsAction(runId: string, offset = 0) {
  if (!id.safeParse(runId).success) return invalid;
  return listRunProblems(runId, z.number().int().min(0).parse(offset));
}
