"use server";

import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { rateLimitResultFromError } from "@/server/api/ratelimit";

import { CriteriaError, getCriteria } from "../criteria";
import {
  copyableCriteria,
  getModelInput,
  getPublishReview,
  getVersionChanges,
  listCopySources,
  listPreviewApplications,
  previewEvaluation,
  SAMPLE_TEXT_LIMIT,
} from "./data";

export type EditorResult<T> = { success: true; data: T } | { success: false; error: string };

async function run<T>(work: () => Promise<T>): Promise<EditorResult<T>> {
  try {
    return { success: true, data: await work() };
  } catch (error) {
    const t = await getTranslations("server.evaluations.criteria.errors");
    if (error instanceof CriteriaError) return { success: false, error: t(error.code) };
    if (rateLimitResultFromError(error)) return { success: false, error: t("rate_limited") };
    // Anything else reaches the client as a failed request, which it can retry.
    throw error;
  }
}

const id = z.uuid();
const target = z.union([
  z.object({ applicationId: id }),
  z.object({ sampleText: z.string().trim().min(1).max(SAMPLE_TEXT_LIMIT) }),
]);
const engine = z.enum(["rules", "ai"]);

export async function loadCriteriaStateAction(jobId: string) {
  return run(() => getCriteria(id.parse(jobId)));
}

export async function listPreviewApplicationsAction(jobId: string) {
  return run(() => listPreviewApplications(id.parse(jobId)));
}

export async function previewCriteriaAction(input: { jobId: string; target: unknown; engine: string }) {
  return run(() => previewEvaluation(id.parse(input.jobId), target.parse(input.target), engine.parse(input.engine)));
}

export async function modelInputAction(input: { jobId: string; target: unknown }) {
  return run(() => getModelInput(id.parse(input.jobId), target.parse(input.target)));
}

export async function listCopySourcesAction(jobId: string) {
  return run(() => listCopySources(id.parse(jobId)));
}

export async function copyCriteriaAction(input: { jobId: string; sourceJobId: string }) {
  return run(() => copyableCriteria(id.parse(input.jobId), id.parse(input.sourceJobId)));
}

export async function publishReviewAction(jobId: string) {
  return run(() => getPublishReview(id.parse(jobId)));
}

export async function versionChangesAction(input: { jobId: string; rubricId: string }) {
  return run(() => getVersionChanges(id.parse(input.jobId), id.parse(input.rubricId)));
}
