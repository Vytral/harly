import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  aiEvaluations,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationReviews,
  evaluationRubrics,
  jobs,
  user,
} from "@harly/db";

import { projectReviewed, type ReviewRow } from "@/lib/evaluation/review-model";
import { coverageOf, MATERIAL_CHANGED, UNREVIEWED, type ScoreFacts } from "@/lib/evaluation/score-facts";

type Reader = Pick<typeof db, "select">;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The machine verdict rows of evaluations, with the gates of their criteria
 * version: what the server needs to project a reviewed score.
 */
export async function loadVerdictRows(evaluationIds: string[], database: Reader = db) {
  return database
    .select({
      evaluationId: evaluationCriterionResults.evaluationId,
      key: evaluationCriterionResults.criterionKey,
      status: evaluationCriterionResults.status,
      weight: evaluationCriterionResults.weight,
      importance: evaluationCriteria.importance,
      excluded: evaluationCriteria.excluded,
      isKnockout: evaluationCriteria.isKnockout,
    })
    .from(evaluationCriterionResults)
    .innerJoin(aiEvaluations, eq(aiEvaluations.id, evaluationCriterionResults.evaluationId))
    .leftJoin(
      evaluationCriteria,
      and(
        eq(evaluationCriteria.rubricId, aiEvaluations.rubricId),
        eq(evaluationCriteria.key, evaluationCriterionResults.criterionKey),
      ),
    )
    .where(inArray(evaluationCriterionResults.evaluationId, evaluationIds));
}

export function toProjectionCriterion(row: Awaited<ReturnType<typeof loadVerdictRows>>[number]) {
  return {
    key: row.key,
    status: row.status,
    weight: row.weight ?? 0,
    importance: row.importance === "required" ? ("required" as const) : ("preferred" as const),
    excluded: row.excluded ?? false,
    isKnockout: row.isKnockout ?? false,
  };
}

/** Versions a person published. Criteria derived from the job cannot be reviewed. */
export const REVIEWABLE_RUBRIC_STATUSES = ["published", "archived"];

/**
 * The same lock that serializes writes of an application's evaluation, so a
 * review and a re-evaluation never see each other half done.
 */
export function evaluationLock(workspaceId: string, applicationId: string) {
  return sql`select pg_advisory_xact_lock(hashtextextended(${`candidate-evaluation:${workspaceId}:${applicationId}`}, 0))`;
}

/**
 * Bring `reviewed_score` in line with the reviews and the current verdicts.
 * Called after a review and after a re-evaluation, in their transaction.
 */
export async function refreshReviewedScore(tx: Tx, evaluationId: string): Promise<void> {
  const [evaluation] = await tx
    .select({
      workspaceId: aiEvaluations.workspaceId,
      applicationId: aiEvaluations.applicationId,
      updatedAt: aiEvaluations.updatedAt,
      reviewedAt: aiEvaluations.reviewedAt,
      status: aiEvaluations.evaluationStatus,
      mode: jobs.evaluationMode,
      rubricStatus: evaluationRubrics.status,
    })
    .from(aiEvaluations)
    .innerJoin(jobs, eq(jobs.id, aiEvaluations.jobId))
    .leftJoin(evaluationRubrics, eq(evaluationRubrics.id, aiEvaluations.rubricId))
    .where(eq(aiEvaluations.id, evaluationId))
    .limit(1);
  if (!evaluation) return;

  const reviewable = REVIEWABLE_RUBRIC_STATUSES.includes(evaluation.rubricStatus ?? "");
  const rows = reviewable ? await loadVerdictRows([evaluationId], tx) : [];
  const reviews = rows.length
    ? await tx
        .select({
          criterionKey: evaluationReviews.criterionKey,
          toStatus: evaluationReviews.toStatus,
          reviewerId: evaluationReviews.reviewerId,
          createdAt: evaluationReviews.createdAt,
        })
        .from(evaluationReviews)
        .where(
          and(
            eq(evaluationReviews.workspaceId, evaluation.workspaceId),
            eq(evaluationReviews.applicationId, evaluation.applicationId),
            inArray(
              evaluationReviews.criterionKey,
              rows.map((row) => row.key),
            ),
          ),
        )
        .orderBy(asc(evaluationReviews.createdAt))
    : [];
  const last = reviews.at(-1);
  if (!last && !evaluation.reviewedAt) return;

  await tx
    .update(aiEvaluations)
    .set({
      // A review of a retired score must not bring one back.
      reviewedScore: last && evaluation.status !== MATERIAL_CHANGED
        ? projectReviewed(
            rows.map(toProjectionCriterion),
            reviews,
            evaluation.mode as "relaxed" | "balanced" | "strict" | undefined,
          ).score
        : null,
      reviewedAt: last?.createdAt ?? null,
      reviewedById: last?.reviewerId ?? null,
      // A review is not a new evaluation run.
      updatedAt: evaluation.updatedAt,
    })
    .where(eq(aiEvaluations.id, evaluationId));
}

/**
 * Score and coverage of the current evaluation of each application, in at most
 * three queries however many applications there are. Callers check scope and
 * blind feedback before asking.
 */
export async function loadScoreFacts(
  workspaceId: string,
  applicationIds: readonly string[],
  database: Reader = db,
): Promise<Map<string, ScoreFacts>> {
  const facts = new Map<string, ScoreFacts>();
  if (applicationIds.length === 0) return facts;
  const rows = await database
    .select({
      id: aiEvaluations.id,
      applicationId: aiEvaluations.applicationId,
      source: aiEvaluations.source,
      score: aiEvaluations.score,
      evidenceCoverage: aiEvaluations.evidenceCoverage,
      reviewedScore: aiEvaluations.reviewedScore,
      reviewedAt: aiEvaluations.reviewedAt,
      reviewedByName: user.name,
      mode: jobs.evaluationMode,
      keyed: sql<boolean>`jsonb_path_exists(${aiEvaluations.criteria}, '$[*].key')`,
      total: sql<number>`jsonb_array_length(${aiEvaluations.criteria})`,
      quoted: sql<number>`(select count(*)::int from jsonb_array_elements(${aiEvaluations.criteria}) as c where nullif(btrim(c->>'evidence'), '') is not null)`,
    })
    .from(aiEvaluations)
    .innerJoin(jobs, eq(jobs.id, aiEvaluations.jobId))
    .leftJoin(user, eq(user.id, aiEvaluations.reviewedById))
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspaceId),
        inArray(aiEvaluations.applicationId, [...applicationIds]),
      ),
    );

  const reviewed = rows.filter((row) => row.reviewedAt);
  const [reviews, verdictRows] = reviewed.length
    ? await Promise.all([
        database
          .select({
            applicationId: evaluationReviews.applicationId,
            criterionKey: evaluationReviews.criterionKey,
            toStatus: evaluationReviews.toStatus,
            createdAt: evaluationReviews.createdAt,
          })
          .from(evaluationReviews)
          .where(
            and(
              eq(evaluationReviews.workspaceId, workspaceId),
              inArray(
                evaluationReviews.applicationId,
                reviewed.map((row) => row.applicationId),
              ),
            ),
          ),
        loadVerdictRows(reviewed.map((row) => row.id), database),
      ])
    : [[], []];

  for (const row of rows) {
    facts.set(row.applicationId, {
      score: row.score,
      ...coverageOf({ ...row, storedCoverage: row.evidenceCoverage, total: Number(row.total), quoted: Number(row.quoted) }),
      ...(row.reviewedAt
        ? {
            reviewedAt: row.reviewedAt.toISOString(),
            reviewedByName: row.reviewedByName,
            reviewedScore: row.reviewedScore,
            reviewedEvidenceCoverage: projectReviewed(
              verdictRows.filter((verdict) => verdict.evaluationId === row.id).map(toProjectionCriterion),
              reviews.filter((review) => review.applicationId === row.applicationId) as Pick<
                ReviewRow,
                "criterionKey" | "toStatus" | "createdAt"
              >[],
              row.mode as "relaxed" | "balanced" | "strict" | undefined,
            ).coverage,
          }
        : UNREVIEWED),
    });
  }
  return facts;
}
