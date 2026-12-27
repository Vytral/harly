import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";

import {
  aiEvaluationRevisions,
  aiEvaluations,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationReviews,
  evaluationRubrics,
  user,
} from "@harly/db";

import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { REVIEWABLE_RUBRIC_STATUSES } from "@/features/evaluations/score-facts";
import { criterionChanged, latestReviews } from "@/lib/evaluation/review-model";
import { readVerdictStatus, type VerdictStatus } from "@/lib/evaluation/projection";
import { coverageOfCriteria, type CoverageBasis } from "@/lib/evaluation/score-facts";

export type ReviewEntry = {
  id: string;
  action: "confirm" | "override";
  fromStatus: VerdictStatus | null;
  toStatus: VerdictStatus;
  note: string | null;
  reviewerName: string | null;
  at: string;
  /** Criteria version it was made on. */
  version: number | null;
};

export type CriterionSupport = {
  outcome: "supported" | "contradicted" | "unsupported" | "unverifiable";
  /** Code; its sentence is `features.evaluationSupport.reasons.<reason>`. */
  reason: string | null;
  /** The quote that was checked, also when it was then withdrawn. */
  quote: string | null;
  passage: string | null;
};

export type CriterionDetail = {
  key: string;
  label: string;
  required: boolean;
  disqualifier: boolean;
  private: boolean;
  /** Effective verdict: the latest review, or else the machine. */
  status: VerdictStatus;
  machineStatus: VerdictStatus;
  quote: string | null;
  quoteVerified: boolean | null;
  source: "resume" | "application_answer" | "profile" | null;
  /** Whether the quote supports the verdict: what was checked, and the text around it. */
  support: CriterionSupport | null;
  missing: string | null;
  confidence: "low" | "medium" | "high" | null;
  /** Newest first. */
  reviews: ReviewEntry[];
  /** Why the latest review should be looked at again. */
  stale: "criterion_changed" | "other_version" | "reevaluated" | null;
};

export type EvaluationRun = {
  id: string;
  current: boolean;
  at: string;
  version: number | null;
  source: "ai" | "rules";
  modelId: string;
  engineVersion: string;
  score: number | null;
  evidenceCoverage: number | null;
  evidenceCoverageBasis: CoverageBasis | null;
};

export type EvaluationDetail = {
  version: number | null;
  /** A newer version is published than the one this was scored on. */
  newerVersion: number | null;
  reviewable: boolean;
  /** The viewer may not read the private criteria, so no per-criterion rows. */
  criteriaWithheld: boolean;
  outputHash: string | null;
  inputWarnings: Array<{ kind: string; excerpt: string; source: string }>;
  criteria: CriterionDetail[];
  runs: EvaluationRun[];
};

const RUNS_SHOWN = 20;

/** Stored with the criteria of an evaluation; older rows have none. */
function supportOf(entry: Record<string, unknown> | undefined): CriterionSupport | null {
  const support = entry?.support as Partial<Record<keyof CriterionSupport, unknown>> | undefined;
  const outcome = support?.outcome;
  if (
    outcome !== "supported" &&
    outcome !== "contradicted" &&
    outcome !== "unsupported" &&
    outcome !== "unverifiable"
  ) {
    return null;
  }
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
  return {
    outcome,
    reason: text(support?.reason),
    quote: text(support?.quote),
    passage: text(support?.passage),
  };
}

function confidenceWord(value: number | null): CriterionDetail["confidence"] {
  if (value === null) return null;
  return value >= 85 ? "high" : value >= 60 ? "medium" : "low";
}

/**
 * The evidence view of several applications of one workspace, in a fixed number
 * of queries. The caller has checked scope and blind feedback for every id.
 */
export async function loadEvaluationDetails(
  workspaceId: string,
  applicationIds: readonly string[],
  viewer: { permissions: readonly string[] },
): Promise<Map<string, EvaluationDetail>> {
  const details = new Map<string, EvaluationDetail>();
  if (applicationIds.length === 0) return details;
  const evaluations = await db
    .select()
    .from(aiEvaluations)
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspaceId),
        inArray(aiEvaluations.applicationId, [...applicationIds]),
      ),
    );
  if (evaluations.length === 0) return details;
  // The same rule as every other reader of evaluation text: a row that comes
  // back blanked is one whose criteria this viewer may not read.
  const shared = await shareableEvaluationText(evaluations, viewer);
  const ids = evaluations.map((evaluation) => evaluation.id);
  const jobIds = [...new Set(evaluations.map((evaluation) => evaluation.jobId))];

  const [rubrics, results, reviews, revisions] = await Promise.all([
    db
      .select({
        id: evaluationRubrics.id,
        jobId: evaluationRubrics.jobId,
        version: evaluationRubrics.version,
        status: evaluationRubrics.status,
      })
      .from(evaluationRubrics)
      .where(
        and(
          eq(evaluationRubrics.workspaceId, workspaceId),
          inArray(evaluationRubrics.jobId, jobIds),
        ),
      ),
    db
      .select()
      .from(evaluationCriterionResults)
      .where(inArray(evaluationCriterionResults.evaluationId, ids)),
    db
      .select({ review: evaluationReviews, reviewerName: user.name })
      .from(evaluationReviews)
      .leftJoin(user, eq(user.id, evaluationReviews.reviewerId))
      .where(
        and(
          eq(evaluationReviews.workspaceId, workspaceId),
          inArray(
            evaluationReviews.applicationId,
            evaluations.map((evaluation) => evaluation.applicationId),
          ),
        ),
      )
      .orderBy(asc(evaluationReviews.createdAt)),
    db
      .select()
      .from(aiEvaluationRevisions)
      .where(
        and(
          eq(aiEvaluationRevisions.workspaceId, workspaceId),
          inArray(aiEvaluationRevisions.evaluationId, ids),
        ),
      )
      .orderBy(desc(aiEvaluationRevisions.revision)),
  ]);

  const rubricById = new Map(rubrics.map((rubric) => [rubric.id, rubric]));
  const wantedRubrics = [
    ...new Set(
      [...evaluations.map((e) => e.rubricId), ...reviews.map((r) => r.review.rubricId)].filter(
        (id): id is string => Boolean(id && REVIEWABLE_RUBRIC_STATUSES.includes(rubricById.get(id)?.status ?? "")),
      ),
    ),
  ];
  const criteria = wantedRubrics.length
    ? await db
        .select()
        .from(evaluationCriteria)
        .where(inArray(evaluationCriteria.rubricId, wantedRubrics))
        .orderBy(asc(evaluationCriteria.position), asc(evaluationCriteria.key))
    : [];
  const criterionOf = new Map(criteria.map((c) => [`${c.rubricId}:${c.key}`, c]));
  const versionOf = (id: string | null | undefined) => (id ? (rubricById.get(id)?.version ?? null) : null);
  const meaning = (c: (typeof criteria)[number]) => ({
    label: c.label,
    type: c.type,
    description: c.description,
    minimumValue: c.minimumValue,
    excluded: c.excluded,
  });

  for (const [index, evaluation] of evaluations.entries()) {
    const rubric = evaluation.rubricId ? rubricById.get(evaluation.rubricId) : undefined;
    const reviewable = Boolean(rubric && REVIEWABLE_RUBRIC_STATUSES.includes(rubric.status));
    const published = rubrics
      .filter((r) => r.jobId === evaluation.jobId && r.status === "published")
      .map((r) => r.version);
    const newest = published.length ? Math.max(...published) : null;
    const stored = Array.isArray(evaluation.criteria)
      ? (evaluation.criteria as Array<Record<string, unknown>>)
      : [];
    const own = reviews.filter((row) => row.review.applicationId === evaluation.applicationId);
    const latest = latestReviews(own.map((row) => row.review));

    const versionCriteria = criteria.filter((c) => c.rubricId === evaluation.rubricId);
    const withheld = shared[index] !== evaluation;
    const rows: CriterionDetail[] = [];
    if (reviewable && !withheld) {
      const resultOf = new Map(
        results.filter((row) => row.evaluationId === evaluation.id).map((row) => [row.criterionKey, row]),
      );
      for (const criterion of versionCriteria) {
        const result = resultOf.get(criterion.key);
        if (!result) continue;
        const machineStatus = readVerdictStatus(result.status);
        const review = latest.get(criterion.key);
        const before = review ? criterionOf.get(`${review.rubricId}:${criterion.key}`) : undefined;
        const stale: CriterionDetail["stale"] = !review
          ? null
          : review.rubricId !== evaluation.rubricId
            ? before && criterionChanged(meaning(before), meaning(criterion))
              ? "criterion_changed"
              : "other_version"
            : review.createdAt < evaluation.updatedAt && review.toStatus !== machineStatus
              ? "reevaluated"
              : null;
        rows.push({
          key: criterion.key,
          label: criterion.label,
          required: criterion.importance === "required" || criterion.isKnockout,
          disqualifier: criterion.excluded,
          private: criterion.isPrivate ?? false,
          status: review?.toStatus ?? machineStatus,
          machineStatus,
          quote: result.evidence,
          quoteVerified: result.quoteVerified,
          source: (result.evidenceSource as CriterionDetail["source"]) ?? null,
          support: supportOf(stored.find((entry) => entry.key === criterion.key)),
          missing: result.missingReason,
          confidence: confidenceWord(result.confidence),
          reviews: own
            .filter((row) => row.review.criterionKey === criterion.key)
            .reverse()
            .map(({ review: entry, reviewerName }) => ({
              id: entry.id,
              action: entry.action,
              fromStatus: entry.fromStatus,
              toStatus: entry.toStatus,
              note: entry.note,
              reviewerName,
              at: entry.createdAt.toISOString(),
              version: versionOf(entry.rubricId),
            })),
          stale,
        });
      }
    }

    const run = (
      id: string,
      current: boolean,
      row: {
        updatedAt: Date | string;
        rubricId: string | null;
        source: string;
        modelId: string;
        engineVersion: string;
        score: number | null;
        evidenceCoverage: number | null;
        criteria: unknown;
      },
    ): EvaluationRun => ({
      id,
      current,
      at: new Date(row.updatedAt).toISOString(),
      version: rubricById.get(row.rubricId ?? "")?.status === "system_default" ? null : versionOf(row.rubricId),
      source: row.source === "rules" ? "rules" : "ai",
      modelId: row.modelId,
      engineVersion: row.engineVersion,
      score: row.score,
      ...coverageOfCriteria(row.source, row.evidenceCoverage, row.criteria),
    });

    details.set(evaluation.applicationId, {
      version: reviewable ? (rubric?.version ?? null) : null,
      newerVersion: reviewable && newest !== null && newest > (rubric?.version ?? 0) ? newest : null,
      reviewable,
      criteriaWithheld: withheld,
      outputHash: evaluation.outputHash,
      inputWarnings: evaluation.inputWarnings ?? [],
      criteria: rows,
      runs: [
        run(evaluation.id, true, evaluation),
        ...revisions
          .filter((revision) => revision.evaluationId === evaluation.id)
          .slice(0, RUNS_SHOWN)
          .map((revision) => run(revision.id, false, revision.snapshot as Parameters<typeof run>[2])),
      ],
    });
  }
  return details;
}
