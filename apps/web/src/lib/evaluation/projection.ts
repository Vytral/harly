/**
 * From verdicts to a score. Pure and shared by both engines, reviews and
 * previews: a model never produces the number.
 */
import { thresholdsForMode, type EvaluationMode } from "./mode";
import type { Support } from "./support";

export const VERDICT_STATUSES = [
  "met",
  "partial",
  "not_met",
  "insufficient_evidence",
  "not_applicable",
] as const;

export type VerdictStatus = (typeof VERDICT_STATUSES)[number];

export type Recommendation = "strong_yes" | "yes" | "maybe" | "no" | "needs_information";

export type Verdict = {
  key: string;
  status: VerdictStatus;
  quote: string | null;
  source: "resume" | "application_answer" | "profile" | null;
  confidence: "low" | "medium" | "high" | null;
  /** What the material lacks, in plain words. */
  missing: string | null;
  /** Whether the quote was found in the material. Null = not checked. */
  quoteVerified: boolean | null;
  /** Whether the quote supports the verdict, and how that was settled. */
  support?: Support | null;
};

export type ProjectionCriterion = {
  key: string;
  importance: "required" | "preferred";
  weight: number;
  /** Disqualifier: `met` means the disqualifying condition applies. */
  excluded?: boolean;
  isKnockout?: boolean;
};

export type Projection = {
  /** Null below the coverage floor: there is no score, not a low one. */
  score: number | null;
  recommendation: Recommendation;
  /** Share (0-100) of the applicable weight that has a verdict. */
  coverage: number;
  requiresHumanReview: boolean;
};

/** Below this share of answered weight there is no score. */
export const SCORE_COVERAGE_FLOOR = 50;

/** Reads any stored status. Older rows say `unknown` or `not_demonstrated`. */
export function readVerdictStatus(status: string | null | undefined): VerdictStatus {
  if (status === "partially_met") return "partial";
  return VERDICT_STATUSES.find((known) => known === status) ?? "insufficient_evidence";
}

/** Points per verdict, in halves so the arithmetic stays exact. */
const HALVES: Partial<Record<VerdictStatus, number>> = { met: 2, partial: 1, not_met: 0 };

export function verdictScore(status: VerdictStatus): number | null {
  const halves = HALVES[status];
  return halves === undefined ? null : halves * 50;
}

export function projectScore(
  criteria: readonly ProjectionCriterion[],
  verdicts: ReadonlyArray<Pick<Verdict, "key" | "status">>,
  mode?: EvaluationMode,
): Projection {
  const thresholds = thresholdsForMode(mode);
  const statusByKey = new Map(verdicts.map((verdict) => [verdict.key, verdict.status]));
  const rows = criteria.map((criterion) => ({
    ...criterion,
    status: statusByKey.get(criterion.key) ?? ("insufficient_evidence" as const),
  }));

  // Disqualifiers only gate: not having one neither raises nor lowers anything.
  const disqualifiers = rows.filter((row) => row.excluded);
  const applicable = rows.filter((row) => !row.excluded && row.status !== "not_applicable");
  const mustHaves = applicable.filter((row) => row.importance === "required" || row.isKnockout);

  let totalWeight = 0;
  let knownWeight = 0;
  let halves = 0;
  for (const row of applicable) {
    const weight = Math.max(0, row.weight);
    totalWeight += weight;
    const points = HALVES[row.status];
    if (points === undefined) continue;
    knownWeight += weight;
    halves += weight * points;
  }

  const coverage = totalWeight > 0 ? Math.round((knownWeight * 100) / totalWeight) : 0;
  const score =
    knownWeight > 0 && knownWeight * 100 >= SCORE_COVERAGE_FLOOR * totalWeight
      ? Math.round((halves * 50) / knownWeight)
      : null;

  const disqualified = disqualifiers.some((row) => row.status === "met");
  const failed = disqualified || mustHaves.some((row) => row.status === "not_met");

  let recommendation: Recommendation;
  if (failed) recommendation = "no";
  else if (score === null || mustHaves.some((row) => row.status === "insufficient_evidence")) {
    recommendation = "needs_information";
  } else {
    const tiers = thresholds.tierThresholds;
    recommendation =
      score >= tiers.strongYesMinScore && mustHaves.every((row) => row.status === "met")
        ? "strong_yes"
        : score >= tiers.yesMinScore
          ? "yes"
          : score >= tiers.maybeMinScore
            ? "maybe"
            : "no";
    // A gate that is only partly met cannot read as a yes.
    if (
      (recommendation === "strong_yes" || recommendation === "yes") &&
      mustHaves.some((row) => row.isKnockout && row.status === "partial")
    ) {
      recommendation = "maybe";
    }
  }

  return {
    score,
    recommendation,
    coverage,
    requiresHumanReview:
      failed ||
      score === null ||
      coverage < thresholds.humanReviewCoverageFloor ||
      applicable.some((row) => row.status === "insufficient_evidence") ||
      disqualifiers.some((row) => row.status === "partial"),
  };
}
