"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db, evaluationRubrics } from "@harly/db";
import { getTranslations } from "@/i18n/server";
import {
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { rateLimitResultFromError } from "@/server/api/ratelimit";

import {
  CriteriaError,
  discardDraft,
  getCriteria,
  publishDraft,
  restoreVersion,
  saveDraft,
  suggestFromJob,
  type CriteriaDraft,
  type CriteriaErrorCode,
  type CriteriaSuggestions,
  type PublishResult,
} from "./criteria";
import { evaluationRubricInputSchema, validateRubricGates } from "./rubric-schema";

export type CriteriaActionFailure = {
  success: false;
  code: CriteriaErrorCode | "rate_limited";
  error: string;
  /** For `conflict`: who saved the draft in the meantime, and its new token. */
  updatedBy?: string | null;
  updatedAt?: string | null;
};

export type CriteriaActionResult<T> = ({ success: true } & T) | CriteriaActionFailure;

async function run<T extends object>(
  jobId: string,
  work: () => Promise<T>,
): Promise<CriteriaActionResult<T>> {
  try {
    const value = await work();
    revalidatePath(`/dashboard/jobs/${jobId}`, "layout");
    return { success: true, ...value };
  } catch (error) {
    const t = await getTranslations("server.evaluations.criteria.errors");
    if (error instanceof CriteriaError) {
      const message =
        error.code === "knockout_needs_required"
          ? (await getTranslations("server.evaluations.rubric"))("knockoutNeedsRequired", {
              key: error.details.key ?? "",
            })
          : error.code === "conflict" && error.details.updatedBy
            ? t("conflictBy", { name: error.details.updatedBy })
            : t(error.code);
      return {
        success: false,
        code: error.code,
        error: message,
        updatedBy: error.details.updatedBy,
        updatedAt: error.details.updatedAt,
      };
    }
    if (rateLimitResultFromError(error)) {
      return { success: false, code: "rate_limited", error: t("rate_limited") };
    }
    throw error;
  }
}

export async function saveCriteriaDraftAction(input: {
  jobId: string;
  criteria: unknown;
  expectedUpdatedAt: string | null;
  expectedPublishedId?: string | null;
  publishCriteria?: boolean;
}): Promise<CriteriaActionResult<{ draft: CriteriaDraft }>> {
  const { jobId, criteria, expectedUpdatedAt, ...options } = input;
  return run(jobId, async () => ({
    draft: await saveDraft(jobId, criteria, expectedUpdatedAt, options),
  }));
}

export async function publishCriteriaDraftAction(input: {
  jobId: string;
  expectedUpdatedAt: string;
  note?: string | null;
  publishCriteria?: boolean;
}): Promise<CriteriaActionResult<PublishResult>> {
  const { jobId, ...rest } = input;
  return run(jobId, () => publishDraft(jobId, rest));
}

export async function discardCriteriaDraftAction(input: {
  jobId: string;
  expectedUpdatedAt?: string;
}): Promise<CriteriaActionResult<{ discarded: boolean }>> {
  return run(input.jobId, () => discardDraft(input.jobId, input.expectedUpdatedAt));
}

export async function restoreCriteriaVersionAction(input: {
  jobId: string;
  rubricId: string;
  expectedUpdatedAt: string | null;
}): Promise<CriteriaActionResult<{ draft: CriteriaDraft }>> {
  return run(input.jobId, async () => ({
    draft: await restoreVersion(input.jobId, input.rubricId, input.expectedUpdatedAt),
  }));
}

export async function suggestCriteriaAction(input: {
  jobId: string;
  ai?: boolean;
}): Promise<CriteriaActionResult<CriteriaSuggestions>> {
  return run(input.jobId, () => suggestFromJob(input.jobId, { ai: input.ai }));
}

export type RubricActionResult =
  | { success: true; rubricId: string; version: number }
  | { success: false; error: string };

/** Replace the job's draft. Publishing is a separate explicit action. */
export async function createEvaluationRubricAction(
  input: unknown,
): Promise<RubricActionResult> {
  const t = await getTranslations("server.evaluations.rubric");
  const parsed = evaluationRubricInputSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidRubric") };
  // Phase 2 governance (§2.3): reject invalid gates before touching auth/DB.
  const gateError = validateRubricGates(parsed.data.criteria, await getTranslations("server.evaluations.rubric"));
  if (gateError) return { success: false, error: gateError };
  const { jobId, criteria } = parsed.data;
  await requireJobPermission("jobs:edit", jobId);

  const current = (await getCriteria(jobId)).draft;
  const result = await saveCriteriaDraftAction({
    jobId,
    criteria,
    expectedUpdatedAt: current?.updatedAt ?? null,
  });
  if (!result.success) return { success: false, error: result.error };
  const saved = await findRubric(result.draft.rubricId);
  return saved
    ? { success: true, rubricId: result.draft.rubricId, version: saved.version }
    : { success: false, error: t("createRubricFailed") };
}

async function findRubric(rubricId: string) {
  const context = await requirePermission("jobs:edit");
  const [rubric] = await db
    .select({ jobId: evaluationRubrics.jobId, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.id, rubricId),
        eq(evaluationRubrics.workspaceId, context.organization.id),
      ),
    )
    .limit(1);
  return rubric ?? null;
}

/** Publish the job's draft, named by its rubric id. */
export async function publishEvaluationRubricAction(input: unknown): Promise<RubricActionResult> {
  const t = await getTranslations("server.evaluations.rubric");
  const parsed = z.object({ rubricId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidRubricInput") };
  const target = await findRubric(parsed.data.rubricId);
  if (!target) return { success: false, error: t("rubricNotFound") };
  await requireJobPermission("jobs:edit", target.jobId);

  const draft = (await getCriteria(target.jobId)).draft;
  if (draft?.rubricId !== parsed.data.rubricId) return { success: false, error: t("rubricNotFound") };
  const result = await publishCriteriaDraftAction({
    jobId: target.jobId,
    expectedUpdatedAt: draft.updatedAt,
  });
  return result.success
    ? { success: true, rubricId: result.rubricId, version: result.version }
    : { success: false, error: result.error };
}
