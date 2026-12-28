import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { aiEvaluations, applications, candidates, db } from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { loadEvaluationDetails } from "@/features/evaluations/view";
import type { ActorAccess } from "@/features/workspaces/actor-access";

/**
 * The evaluation of one application as its screen shows it to this member:
 * nothing while blind feedback withholds it, private criteria only for who may
 * read them. The caller has checked that the actor may see the application.
 */
export async function getEvaluationForApi(actor: ActorAccess, applicationId: string) {
  const workspaceId = actor.workspaceId;
  const [row] = await db
    .select({ evaluation: aiEvaluations })
    .from(aiEvaluations)
    .innerJoin(applications, eq(applications.id, aiEvaluations.applicationId))
    .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.anonymizedAt), isNull(candidates.deletedAt)))
    .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.applicationId, applicationId)))
    .limit(1);
  if (!row) throw ApiError.notFound("This application has no evaluation.");

  const hidden = (await hiddenScoreApplicationIds(actor, [applicationId])).has(applicationId);
  if (hidden) return { applicationId, hidden: true as const };

  const [shared] = await shareableEvaluationText([row.evaluation], actor);
  const detail = (await loadEvaluationDetails(workspaceId, [applicationId], actor)).get(applicationId)!;
  const evaluation = shared!;
  return {
    applicationId,
    hidden: false as const,
    score: evaluation.score,
    recommendation: evaluation.recommendation,
    confidence: evaluation.confidence,
    evidenceCoverage: evaluation.evidenceCoverage,
    requiresHumanReview: evaluation.requiresHumanReview,
    status: evaluation.evaluationStatus,
    source: evaluation.source,
    summary: evaluation.summary || null,
    strengths: (evaluation.strengths as string[] | null) ?? [],
    gaps: (evaluation.gaps as string[] | null) ?? [],
    criteriaVersion: detail.version,
    newerCriteriaVersion: detail.newerVersion,
    criteriaWithheld: detail.criteriaWithheld,
    criteria: detail.criteria.map((criterion) => ({
      key: criterion.key,
      label: criterion.label,
      required: criterion.required,
      disqualifier: criterion.disqualifier,
      private: criterion.private,
      verdict: criterion.status,
      machineVerdict: criterion.machineStatus,
      quote: criterion.quote,
      quoteVerified: criterion.quoteVerified,
      missing: criterion.missing,
      confidence: criterion.confidence,
      reviewed: criterion.reviews.length > 0,
    })),
  };
}
