import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";

import {
  aiEvaluationRevisions,
  aiEvaluations,
  candidateEmbeddings,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationJobs,
  evaluationReviews,
  hiringDecisions,
} from "@harly/db";

import { shareableEvaluationText } from "@/features/evaluations/shareable-text";

import { cascade, excluded, handled,
  byRetention, type CandidateLifecycle } from "./contract";

const FOLLOWS = excluded("has no candidate column: it moves with its application");

/** Automated and human evaluation, and the decisions taken from them (design 05). */
export const evaluationsLifecycle: CandidateLifecycle = {
  domain: "evaluations",
  tables: {
    ai_evaluations: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("ai_evaluations_candidate_id_candidates_id_fk"),
      export: handled,
    },
    ai_evaluation_revisions: {
      merge: FOLLOWS,
      anonymize: cascade("ai_evaluation_revisions_evaluation_id_ai_evaluations_id_fk"),
      erase: cascade("ai_evaluation_revisions_application_id_applications_id_fk"),
      export: handled,
    },
    evaluation_criterion_results: {
      merge: FOLLOWS,
      anonymize: cascade("evaluation_criterion_results_evaluation_id_ai_evaluations_id_fk"),
      erase: cascade("evaluation_criterion_results_evaluation_id_ai_evaluations_id_fk"),
      export: handled,
    },
    evaluation_jobs: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("evaluation_jobs_candidate_id_candidates_id_fk"),
      export: excluded("work queue"),
    },
    candidate_embeddings: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_embeddings_candidate_id_candidates_id_fk"),
      export: excluded("derived search vector of data already exported"),
    },
    // Anonymization deletes the evaluation and keeps its reviews without the
    // note: criterion, verdicts, reviewer, version and date (evaluation_id
    // becomes null).
    evaluation_reviews: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("evaluation_reviews_application_id_applications_id_fk"),
      export: handled,
    },
    hiring_decisions: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("hiring_decisions_application_id_applications_id_fk"),
      export: handled,
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx.update(aiEvaluations).set({ candidateId: survivorId }).where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, duplicateId)));
    await tx.update(evaluationJobs).set({ candidateId: survivorId }).where(and(eq(evaluationJobs.workspaceId, workspaceId), eq(evaluationJobs.candidateId, duplicateId)));
    // The embedding follows the profile that survives.
    await tx.delete(candidateEmbeddings).where(and(eq(candidateEmbeddings.workspaceId, workspaceId), eq(candidateEmbeddings.candidateId, duplicateId)));
  },
  async anonymize({ tx, workspaceId, applicationIds }) {
    if (applicationIds.length === 0) return;
    await tx
      .update(evaluationReviews)
      .set({ note: null })
      .where(and(eq(evaluationReviews.workspaceId, workspaceId), inArray(evaluationReviews.applicationId, applicationIds)));
    await tx
      .update(hiringDecisions)
      .set({ rationale: null, snapshot: null })
      .where(and(eq(hiringDecisions.workspaceId, workspaceId), inArray(hiringDecisions.applicationId, applicationIds)));
  },
  async export({ workspaceId, candidateId, applicationIds, heldApplicationIds }) {
    const none = applicationIds.length === 0;
    const [evaluations, revisions, evidence, reviews, decisions] = await Promise.all([
      db
        .select({
          applicationId: aiEvaluations.applicationId,
          rubricId: aiEvaluations.rubricId,
          source: aiEvaluations.source,
          engine: aiEvaluations.engine,
          engineVersion: aiEvaluations.engineVersion,
          rubricVersion: aiEvaluations.rubricVersion,
          inputHash: aiEvaluations.inputHash,
          outputHash: aiEvaluations.outputHash,
          candidateFactsSnapshot: aiEvaluations.candidateFactsSnapshot,
          skillProfilesSnapshot: aiEvaluations.skillProfilesSnapshot,
          evaluationMetadataSnapshot: aiEvaluations.evaluationMetadataSnapshot,
          criterionDetailsSnapshot: aiEvaluations.criterionDetailsSnapshot,
          impactHighlightsSnapshot: aiEvaluations.impactHighlightsSnapshot,
          evidenceCoverage: aiEvaluations.evidenceCoverage,
          confidence: aiEvaluations.confidence,
          requiresHumanReview: aiEvaluations.requiresHumanReview,
          provider: aiEvaluations.provider,
          modelId: aiEvaluations.modelId,
          score: aiEvaluations.score,
          recommendation: aiEvaluations.recommendation,
          summary: aiEvaluations.summary,
          strengths: aiEvaluations.strengths,
          gaps: aiEvaluations.gaps,
          criteria: aiEvaluations.criteria,
          usedResume: aiEvaluations.usedResume,
          // The score after a person's review; who reviewed stays out.
          reviewedScore: aiEvaluations.reviewedScore,
          reviewedAt: aiEvaluations.reviewedAt,
          // Excerpts of the candidate's own text that were flagged.
          inputWarnings: aiEvaluations.inputWarnings,
          createdAt: aiEvaluations.createdAt,
          updatedAt: aiEvaluations.updatedAt,
        })
        .from(aiEvaluations)
        .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, candidateId)))
        .orderBy(desc(aiEvaluations.updatedAt)),
      none
        ? []
        : db
            .select({
              evaluationId: aiEvaluationRevisions.evaluationId,
              applicationId: aiEvaluationRevisions.applicationId,
              revision: aiEvaluationRevisions.revision,
              snapshot: aiEvaluationRevisions.snapshot,
              createdAt: aiEvaluationRevisions.createdAt,
            })
            .from(aiEvaluationRevisions)
            .where(
              and(
                eq(aiEvaluationRevisions.workspaceId, workspaceId),
                inArray(aiEvaluationRevisions.applicationId, applicationIds),
              ),
            )
            .orderBy(desc(aiEvaluationRevisions.createdAt)),
      db
        .select({
          evaluationId: evaluationCriterionResults.evaluationId,
          criterionKey: evaluationCriterionResults.criterionKey,
          label: evaluationCriterionResults.label,
          status: evaluationCriterionResults.status,
          score: evaluationCriterionResults.score,
          weight: evaluationCriterionResults.weight,
          evidence: evaluationCriterionResults.evidence,
          evidenceSource: evaluationCriterionResults.evidenceSource,
          confidence: evaluationCriterionResults.confidence,
          missingReason: evaluationCriterionResults.missingReason,
          rubricId: aiEvaluations.rubricId,
        })
        .from(evaluationCriterionResults)
        .innerJoin(aiEvaluations, eq(aiEvaluations.id, evaluationCriterionResults.evaluationId))
        .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, candidateId))),
      none
        ? []
        : db
            .select({
              applicationId: evaluationReviews.applicationId,
              criterionKey: evaluationReviews.criterionKey,
              label: evaluationCriterionResults.label,
              // A review outlives its evaluation; its version still names the criterion.
              rubricLabel: evaluationCriteria.label,
              previousResult: evaluationReviews.fromStatus,
              result: evaluationReviews.toStatus,
              createdAt: evaluationReviews.createdAt,
            })
            .from(evaluationReviews)
            .leftJoin(
              evaluationCriterionResults,
              and(
                eq(evaluationCriterionResults.evaluationId, evaluationReviews.evaluationId),
                eq(evaluationCriterionResults.criterionKey, evaluationReviews.criterionKey),
              ),
            )
            .leftJoin(
              evaluationCriteria,
              and(
                eq(evaluationCriteria.rubricId, evaluationReviews.rubricId),
                eq(evaluationCriteria.key, evaluationReviews.criterionKey),
              ),
            )
            .where(
              and(
                eq(evaluationReviews.workspaceId, workspaceId),
                inArray(evaluationReviews.applicationId, applicationIds),
              ),
            )
            .orderBy(asc(evaluationReviews.createdAt), asc(evaluationReviews.id)),
      none
        ? []
        : db
            .select({
              applicationId: hiringDecisions.applicationId,
              outcome: hiringDecisions.outcome,
              createdAt: hiringDecisions.createdAt,
            })
            .from(hiringDecisions)
            .where(
              and(
                eq(hiringDecisions.workspaceId, workspaceId),
                inArray(hiringDecisions.applicationId, applicationIds),
              ),
            )
            .orderBy(asc(hiringDecisions.createdAt), asc(hiringDecisions.id)),
    ]);
    // Free text from an evaluation can repeat private guidance.
    const viewer = "candidate_export";
    const shared = await shareableEvaluationText(evaluations, viewer);
    const snapshots = await shareableEvaluationText(
      revisions.map((row) => {
        // A stored revision is a whole evaluation row: never with who ran it.
        const { generatedById, reviewedById, ...snapshot } = row.snapshot as Record<string, unknown>;
        void generatedById;
        void reviewedById;
        return snapshot as { rubricId: string | null };
      }),
      viewer,
    );
    const sharedEvidence = await shareableEvaluationText(evidence, viewer);
    return {
      aiEvaluations: shared.map((row) => ({ ...row, rubricId: undefined })),
      aiEvaluationRevisions: revisions.map((row, index) => ({ ...row, snapshot: snapshots[index] })),
      evaluationEvidence: sharedEvidence.map((row) => ({ ...row, rubricId: undefined })),
      // The criterion and its result: no notes, guidance or reviewer names.
      criterionReviews: reviews.map(({ label, rubricLabel, ...review }) => ({
        ...review,
        // The key is internal, so a criterion without a stored name has none here.
        criterion: label ?? rubricLabel ?? null,
        reviewer: "team member",
      })),
      decisions: decisions
        .filter(
          (decision) =>
            !(decision.outcome === "do_not_proceed" && heldApplicationIds.has(decision.applicationId)),
        )
        .map((decision) => ({ ...decision, decidedBy: "team member" })),
    };
  },
};
