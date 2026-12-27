/**
 * Human review of verdicts. The effective verdict of a criterion is its latest
 * review, so it outlives a re-evaluation; the machine verdict stays stored.
 */
import type { EvaluationMode } from "./mode";
import {
  projectScore,
  readVerdictStatus,
  type ProjectionCriterion,
  type VerdictStatus,
} from "./projection";

export type ReviewRow = {
  id: string;
  criterionKey: string;
  action: "confirm" | "override";
  fromStatus: VerdictStatus | null;
  toStatus: VerdictStatus;
  rubricId: string | null;
  createdAt: Date;
};

/** The latest review of each criterion. `reviews` in any order. */
export function latestReviews<T extends Pick<ReviewRow, "criterionKey" | "createdAt">>(
  reviews: readonly T[],
): Map<string, T> {
  const latest = new Map<string, T>();
  for (const review of reviews) {
    const current = latest.get(review.criterionKey);
    if (!current || review.createdAt >= current.createdAt) latest.set(review.criterionKey, review);
  }
  return latest;
}

export function projectReviewed(
  criteria: ReadonlyArray<ProjectionCriterion & { status: string }>,
  reviews: ReadonlyArray<Pick<ReviewRow, "criterionKey" | "createdAt" | "toStatus">>,
  mode?: EvaluationMode,
) {
  const latest = latestReviews(reviews);
  return projectScore(
    criteria,
    criteria.map((criterion) => ({
      key: criterion.key,
      status: latest.get(criterion.key)?.toStatus ?? readVerdictStatus(criterion.status),
    })),
    mode,
  );
}

type Meaning = {
  label: string;
  type: string;
  description: string | null;
  minimumValue: number | null;
  excluded: boolean;
};

/** Whether what the reviewer judged is no longer what the criterion says. */
export function criterionChanged(before: Meaning, after: Meaning): boolean {
  return (
    before.label !== after.label ||
    before.type !== after.type ||
    (before.description ?? "") !== (after.description ?? "") ||
    before.minimumValue !== after.minimumValue ||
    before.excluded !== after.excluded
  );
}

/** Findings first, gaps in information last: the two never sit together. */
const STATUS_ORDER: Record<VerdictStatus, number> = {
  not_met: 0,
  partial: 1,
  met: 2,
  insufficient_evidence: 3,
  not_applicable: 4,
};

export type CriterionGroup = "required" | "other" | "disqualifier";

export function criterionGroup(criterion: {
  required: boolean;
  disqualifier: boolean;
}): CriterionGroup {
  return criterion.disqualifier ? "disqualifier" : criterion.required ? "required" : "other";
}

export function orderCriteria<
  T extends { required: boolean; disqualifier: boolean; status: VerdictStatus },
>(criteria: readonly T[]): Array<{ group: CriterionGroup; criteria: T[] }> {
  return (["required", "other", "disqualifier"] as const)
    .map((group) => ({
      group,
      criteria: criteria
        .filter((criterion) => criterionGroup(criterion) === group)
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
    }))
    .filter((section) => section.criteria.length > 0);
}
