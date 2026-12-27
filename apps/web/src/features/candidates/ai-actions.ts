"use server";

import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import {
  getRolePolicy,
  requireCandidatePermission,
  requireApplicationPermission,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { ANONYMIZATION_BLOCKED_MESSAGES } from "@/lib/ai/candidate-context";
import { evaluateApplication } from "@/features/evaluations/evaluate";
import { kickEvaluationRuns } from "@/features/evaluations/run-kick";
import { startRun } from "@/features/evaluations/runs";
import { enforceRateLimit } from "@/server/api/ratelimit";
import {
  detectCandidateDuplicatesForWorkspace,
  type DuplicateMatch,
} from "@/features/candidates/duplicate-detection";

const log = createLogger("candidate-ai");

const generateSchema = z.object({
  applicationId: z.uuid(),
});

export type GenerateAiEvaluationResult =
  /**
   * `aiFellBack`: AI is configured but this score came from the rules.
   * `unchanged`: the evaluation already matched the current profile and job,
   * so nothing new was recorded.
   */
  | { success: true; source: "ai" | "rules"; aiFellBack: boolean; aiLimitReached?: true; unchanged: boolean }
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
      ...(outcome.aiLimitReached ? { aiLimitReached: true as const } : {}),
      unchanged: !outcome.changed,
    };
  } catch (error) {
    if (isAiLimitError(error)) {
      return { success: false, error: (await getTranslations("server.aiUsage"))("evaluationKept") };
    }
    log.error({ err: error }, "Automatic evaluation failed");
    return {
      success: false,
      error:
        t("autoEvaluationFailed"),
    };
  }
}

// ── Bulk scoring ────────────────────────────────────────────────────────────

export type BulkGenerateResult =
  /** Queued: the run evaluates `queued` applications in the background. */
  | { success: true; queued: number; runId: string | null }
  | { success: false; error: string };

const bulkSchema = z.object({ jobId: z.uuid() });

/**
 * Score the active applications of a job that have no score from the current
 * engine and criteria version, as a re-evaluation run.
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

  // Bound abuse: a member with collab:write could otherwise loop bulk scoring
  // and drain the workspace's AI key (IA-01).
  try {
    await enforceRateLimit(`bulk-ai:${context.organization.id}`, {
      limit: 20,
      windowMs: 10 * 60_000,
    });
  } catch {
    return {
      success: false,
      error: t("tooManyBulkScoringRequests"),
    };
  }

  const started = await startRun(parsed.data.jobId, { kind: "rate" });
  if (started.ok) {
    kickEvaluationRuns();
    revalidatePath(`/dashboard/jobs/${parsed.data.jobId}`);
    return { success: true, queued: started.total, runId: started.runId };
  }
  if (started.reason === "nothing") return { success: true, queued: 0, runId: null };
  return { success: false, error: t(started.reason === "active" ? "runAlreadyActive" : "permissionDenied") };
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
    if (isAiLimitError(error)) return { ok: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error({ err: error }, "Duplicate detection AI call failed");
    return {
      ok: false,
      error: t("duplicateDetectionFailed"),
    };
  }
}
