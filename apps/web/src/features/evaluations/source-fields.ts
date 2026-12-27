import type { CandidateScore } from "@/lib/ai/schemas";
import type { RulesEvaluation } from "@/lib/evaluation/rules";

/**
 * The quality fields that depend on who produced the score. The rules engine
 * always runs (it supplies facts, rubric and impact snapshots), but an AI
 * evaluation must not carry the rules engine's criteria, coverage or review
 * flag: the card would show rules rows and "Evidence 0%" under an AI score.
 * For AI, coverage is the share of the AI's own criteria backed by a quote.
 */
/**
 * Bump when the scoring prompt, calibration or criteria handling changes, so
 * scores produced by the old prompt are treated as stale.
 */
export const SCORE_PROMPT_VERSION = "p2";

/** The same for the per-criterion verdict prompt, used with published criteria. */
export const VERDICT_PROMPT_VERSION = "p3";

/** Engine version persisted for AI rows; bulk scoring compares against it. */
export function aiEngineVersion(
  modelId: string,
  mode: string,
  promptVersion: string = SCORE_PROMPT_VERSION,
): string {
  return `${modelId}:${mode}:${promptVersion}`;
}

export function sourceScopedEvaluationFields(
  source: "ai" | "rules",
  rules: RulesEvaluation,
  result: CandidateScore,
) {
  if (source === "rules") {
    return {
      criterionResults: rules.criterionResults,
      criterionDetailsSnapshot: rules.criterionAssessments,
      evidenceCoverage: rules.evidenceCoverage,
      confidence: rules.confidence,
      requiresHumanReview: rules.requiresHumanReview,
    };
  }
  const criteria = result.criteria;
  const backed = criteria.filter((criterion) => criterion.evidence?.trim()).length;
  return {
    criterionResults: undefined,
    criterionDetailsSnapshot: null,
    evidenceCoverage: criteria.length > 0 ? Math.round((backed / criteria.length) * 100) : 0,
    confidence: null,
    requiresHumanReview: false,
  };
}
