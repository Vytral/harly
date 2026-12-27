"use server";

import { revalidatePath } from "next/cache";
import { and, eq, notInArray } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";
import { aiEngineVersion, VERDICT_PROMPT_VERSION } from "@/features/evaluations/source-fields";

import { aiEvaluations, applications, db, jobs } from "@harly/db";

import {
  getRolePolicy,
  requireCandidatePermission,
  requireApplicationPermission,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { ANONYMIZATION_BLOCKED_MESSAGES } from "@/lib/ai/candidate-context";
import { RULES_EVALUATION_VERSION } from "@/lib/evaluation/version";
import { evaluateApplication } from "@/features/evaluations/evaluate";
import { getPublishedRubric } from "@/features/evaluations/service";
import { enforceRateLimit } from "@/server/api/ratelimit";
import type { EvaluationMode } from "@/lib/evaluation/mode";
import {
  detectCandidateDuplicatesForWorkspace,
  type DuplicateMatch,
} from "@/features/candidates/duplicate-detection";

const generateSchema = z.object({
  applicationId: z.uuid(),
});

export type GenerateAiEvaluationResult =
  /**
   * `aiFellBack`: AI is configured but this score came from the rules.
   * `unchanged`: the evaluation already matched the current profile and job,
   * so nothing new was recorded.
   */
  | { success: true; source: "ai" | "rules"; aiFellBack: boolean; unchanged: boolean }
  | { success: false; error: string; reason?: "not_configured" };

/** Generate (or regenerate) the AI fit evaluation for one application. */
export async function generateAiEvaluationAction(input: {
  applicationId: string;
}): Promise<GenerateAiEvaluationResult> {
  const t = await getTranslations("server.candidates.ai");
  const parsed = generateSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: t("invalidApplication") };
  }

  let context;
  try {
    context = await requireApplicationPermission(
      "collab:write",
      parsed.data.applicationId,
    );
  } catch {
    return {
      success: false,
      error: t("noPermissionAutoEvaluate"),
    };
  }
  const workspaceId = context.organization.id;
  try {
    await enforceRateLimit(`ai-score:${workspaceId}:${context.user.id}`, {
      limit: 30,
      windowMs: 10 * 60_000,
    });
  } catch {
    return {
      success: false,
      error: t("tooManyScoringRequests"),
    };
  }

  try {
    const outcome = await evaluateApplication({
      workspaceId,
      applicationId: parsed.data.applicationId,
      actor: { id: context.user.id, email: context.user.email },
      trigger: "manual",
    });
    if (!outcome) return { success: false, error: t("applicationNotFound") };

    revalidatePath(`/dashboard/candidates/${outcome.candidateId}`);
    revalidatePath("/dashboard/pipeline");
    revalidatePath("/dashboard/jobs");
    revalidatePath(`/dashboard/jobs/${outcome.jobId}`);
    revalidatePath("/dashboard/talent-pool");
    return {
      success: true,
      source: outcome.source,
      aiFellBack: outcome.aiFellBack,
      unchanged: !outcome.changed,
    };
  } catch (error) {
    console.error("Automatic evaluation failed", error);
    return {
      success: false,
      error:
        t("autoEvaluationFailed"),
    };
  }
}

// ── Bulk scoring ────────────────────────────────────────────────────────────

export type BulkGenerateResult =
  | {
      success: true;
      succeeded: number;
      failed: number;
      remaining: number;
      /** Scored with the rules because the AI call failed. */
      fellBack: number;
    }
  | { success: false; error?: string; reason?: "not_configured" };

const BULK_BATCH_SIZE = 25;

const bulkSchema = z.object({ jobId: z.uuid() });

/**
 * Score up to BULK_BATCH_SIZE unscored applicants for a given job.
 * Returns how many remain so the caller can loop until 0.
 */
export async function bulkGenerateAiEvaluationsForJobAction(input: {
  jobId: string;
}): Promise<BulkGenerateResult> {
  const t = await getTranslations("server.candidates.ai");
  const parsed = bulkSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: t("invalidJob") };
  }

  let context;
  try {
    context = await requireJobPermission("collab:write", parsed.data.jobId);
  } catch {
    return { success: false, error: t("permissionDenied") };
  }
  const workspaceId = context.organization.id;

  // Bound abuse: a member with collab:write could otherwise loop bulk scoring
  // and drain the workspace's AI key (IA-01).
  try {
    await enforceRateLimit(`bulk-ai:${workspaceId}`, {
      limit: 20,
      windowMs: 10 * 60_000,
    });
  } catch {
    return {
      success: false,
      error: t("tooManyBulkScoringRequests"),
    };
  }

  const aiConfig = await getWorkspaceAiConfig(workspaceId);
  const currentEvaluationSource = aiConfig ? "ai" : "rules";
  const [job] = await db
    .select({ evaluationMode: jobs.evaluationMode })
    .from(jobs)
    .where(
      and(eq(jobs.id, parsed.data.jobId), eq(jobs.workspaceId, workspaceId)),
    )
    .limit(1);
  const evaluationMode: EvaluationMode = job?.evaluationMode === "relaxed" || job?.evaluationMode === "strict"
    ? job.evaluationMode
    : "balanced";
  const published = aiConfig
    ? await getPublishedRubric(workspaceId, parsed.data.jobId)
    : null;
  const currentEvaluationVersion = aiConfig
    ? aiEngineVersion(aiConfig.modelId, evaluationMode, published ? VERDICT_PROMPT_VERSION : undefined)
    : `${RULES_EVALUATION_VERSION}:${evaluationMode}`;

  // Re-score applications without an evaluation or with an obsolete engine
  // version. This makes rubric/engine improvements actually reach existing
  // candidates instead of leaving stale scores visible forever.
  const scoredIds = db
    .select({ applicationId: aiEvaluations.applicationId })
    .from(aiEvaluations)
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspaceId),
        eq(aiEvaluations.source, currentEvaluationSource),
        eq(aiEvaluations.engineVersion, currentEvaluationVersion),
      ),
    );

  const unscoredApps = await db
    .select({ applicationId: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.jobId, parsed.data.jobId),
        eq(applications.status, "active"),
        notInArray(applications.id, scoredIds),
      ),
    );

  // The job permission is necessary but not sufficient: a candidate can be
  // deleted or otherwise unavailable even when the job itself is assigned.
  // Authorize every application in the batch before starting any provider
  // call, so a mixed-scope request cannot partially score candidates.
  try {
    await Promise.all(
      unscoredApps.map(({ applicationId }) =>
        requireApplicationPermission("collab:write", applicationId),
      ),
    );
  } catch {
    return { success: false, error: t("permissionDenied") };
  }

  const remaining = Math.max(0, unscoredApps.length - BULK_BATCH_SIZE);
  const batch = unscoredApps.slice(0, BULK_BATCH_SIZE);

  // Run up to 5 concurrent scoring calls.
  const CONCURRENCY = 5;
  let succeeded = 0;
  let failed = 0;
  let fellBack = 0;

  for (let i = 0; i < batch.length; i += CONCURRENCY) {
    const chunk = batch.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(
      chunk.map(({ applicationId }) =>
        generateAiEvaluationAction({ applicationId }),
      ),
    );
    for (const r of results) {
      if (r.status === "fulfilled" && r.value.success) {
        succeeded++;
        if (r.value.aiFellBack) fellBack++;
      } else {
        failed++;
      }
    }
  }

  return { success: true, succeeded, failed, remaining, fellBack };
}

// ── Duplicate detection ─────────────────────────────────────────────────────

export type { DuplicateMatch } from "@/features/candidates/duplicate-detection";

export type DetectDuplicatesResult =
  | { ok: true; matches: DuplicateMatch[] }
  | { ok: false; error: string };

const detectSchema = z.object({ candidateId: z.uuid() });

/**
 * Use AI to compare a candidate against name-alike candidates in the workspace
 * and return confidence-ranked duplicate matches.
 */
export async function detectCandidateDuplicatesAction(input: {
  candidateId: string;
}): Promise<DetectDuplicatesResult> {
  const t = await getTranslations("server.candidates.ai");
  const parsed = detectSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: t("invalidCandidate") };
  }

  let context;
  try {
    context = await requireCandidatePermission(
      "collab:write",
      parsed.data.candidateId,
    );
    const scope = (await getRolePolicy(
      context.organization.id,
      context.roleKey,
    )).scope;
    if (
      scope.jobAccess !== "all" ||
      scope.departments.length > 0 ||
      scope.regions.length > 0
    ) {
      return {
        ok: false,
        error: t("duplicateDetectionNeedsAccess"),
      };
    }
  } catch {
    return {
      ok: false,
      error: t("noPermissionDuplicateDetection"),
    };
  }
  const workspaceId = context.organization.id;

  const aiConfig = await getWorkspaceAiConfig(workspaceId);
  if (!aiConfig) {
    return { ok: false, error: t("aiNotConfigured") };
  }
  if (aiConfig.resumeAnonymization) {
    return { ok: false, error: ANONYMIZATION_BLOCKED_MESSAGES.duplicateDetection };
  }

  try {
    const matches = await detectCandidateDuplicatesForWorkspace({
      workspaceId,
      candidateId: parsed.data.candidateId,
      config: aiConfig,
    });
    return { ok: true, matches };
  } catch (error) {
    console.error("Duplicate detection AI call failed", error);
    return {
      ok: false,
      error: t("duplicateDetectionFailed"),
    };
  }
}
