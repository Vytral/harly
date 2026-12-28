/**
 * The score of an evaluation together with its evidence coverage, a separate
 * metric. Every surface that shows the one shows the other, so both travel in
 * one shape.
 */

/**
 * What the coverage percentage counts:
 * - `published_criteria_weight`: weight of the published criteria with a verdict.
 * - `job_criteria_weight`: the same, over criteria derived from the job fields.
 * - `criteria_with_quotes`: share of the model's own criteria that carry a
 *   quote. Not a share of any weight.
 */
export type CoverageBasis =
  | "published_criteria_weight"
  | "job_criteria_weight"
  | "criteria_with_quotes";

export type ScoreFacts = {
  /** Null when there is not enough information: never read it as 0. */
  score: number | null;
  evidenceCoverage: number | null;
  evidenceCoverageBasis: CoverageBasis | null;
  /** Set once a person reviewed a verdict; `reviewedScore` may still be null. */
  reviewedAt: string | null;
  reviewedByName: string | null;
  reviewedScore: number | null;
  reviewedEvidenceCoverage: number | null;
};

/** `ai_evaluations.evaluation_status` of a score whose material is gone. */
export const MATERIAL_CHANGED = "material_changed";

export const UNREVIEWED = {
  reviewedAt: null,
  reviewedByName: null,
  reviewedScore: null,
  reviewedEvidenceCoverage: null,
} as const;

export function coverageOf(input: {
  source: string;
  storedCoverage: number | null;
  /** The criteria carry rubric keys: a published version was used. */
  keyed: boolean;
  total: number;
  quoted: number;
}): Pick<ScoreFacts, "evidenceCoverage" | "evidenceCoverageBasis"> {
  if (!input.keyed && input.source !== "rules") {
    return input.total > 0
      ? {
          evidenceCoverage: Math.round((input.quoted * 100) / input.total),
          evidenceCoverageBasis: "criteria_with_quotes",
        }
      : { evidenceCoverage: null, evidenceCoverageBasis: null };
  }
  return input.storedCoverage === null
    ? { evidenceCoverage: null, evidenceCoverageBasis: null }
    : {
        evidenceCoverage: input.storedCoverage,
        evidenceCoverageBasis: input.keyed ? "published_criteria_weight" : "job_criteria_weight",
      };
}

export function coverageOfCriteria(
  source: string,
  storedCoverage: number | null,
  criteria: unknown,
) {
  const list = Array.isArray(criteria) ? (criteria as Array<Record<string, unknown>>) : [];
  return coverageOf({
    source,
    storedCoverage,
    keyed: list.some((criterion) => "key" in criterion),
    total: list.length,
    quoted: list.filter((criterion) => typeof criterion.evidence === "string" && criterion.evidence.trim())
      .length,
  });
}

/** Message key under `features.evaluationView` for a coverage percentage. */
export function coverageMessageKey(basis: unknown) {
  return basis === "published_criteria_weight"
    ? "coveragePublished"
    : basis === "criteria_with_quotes"
      ? "coverageQuotes"
      : "coverageJob";
}

/** A sentence for text that is not translated: model prompts and tool results. */
export function describeCoverage(facts: Pick<ScoreFacts, "evidenceCoverage" | "evidenceCoverageBasis">): string {
  const { evidenceCoverage: percent, evidenceCoverageBasis: basis } = facts;
  if (percent === null || basis === null) return "Evidence coverage not recorded";
  if (basis === "criteria_with_quotes") return `Quoted evidence for ${percent}% of the criteria`;
  return basis === "published_criteria_weight"
    ? `Evidence for ${percent}% of the criteria weight`
    : `Evidence for ${percent}% of the weight of the criteria taken from the job`;
}

/** The coverage fields every API, tool and event result carries next to a score. */
export function coverageFields(facts: Partial<ScoreFacts> | null | undefined) {
  return {
    evidenceCoverage: facts?.evidenceCoverage ?? null,
    evidenceCoverageBasis: facts?.evidenceCoverageBasis ?? null,
    ...(facts?.reviewedAt
      ? {
          reviewed: {
            score: facts.reviewedScore ?? null,
            evidenceCoverage: facts.reviewedEvidenceCoverage ?? null,
            at: facts.reviewedAt,
            by: facts.reviewedByName ?? null,
          },
        }
      : {}),
  };
}
