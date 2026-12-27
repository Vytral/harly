import { tableSection } from "./access-section";
import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";

import {
  aiEvaluationRevisions,
  aiEvaluations,
  candidateEmbeddings,
  db,
  evaluationCriterionResults,
  evaluationJobs,
  evaluationReviews,
  hiringDecisions,
} from "@harly/db";

import { shareableEvaluationText } from "@/features/evaluations/shareable-text";

import { cascade, excluded, handled,
  byRetention, type CandidateLifecycle } from "./contract";

const FOLLOWS = excluded("has no candidate column: it moves with its application");

const INTERNAL = "the team's own assessment, only in an authorized export";

/** Automated and human evaluation, and the decisions taken from them (design 05). */
export const evaluationsLifecycle: CandidateLifecycle = {
  domain: "evaluations",
  tables: {
    ai_evaluations: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("ai_evaluations_candidate_id_candidates_id_fk"),
      export: handled,
      accessExport: handled,
    },
    ai_evaluation_revisions: {
      merge: FOLLOWS,
      anonymize: cascade("ai_evaluation_revisions_evaluation_id_ai_evaluations_id_fk"),
      erase: cascade("ai_evaluation_revisions_application_id_applications_id_fk"),
      export: handled,
      accessExport: handled,
    },
    evaluation_criterion_results: {
      merge: FOLLOWS,
      anonymize: cascade("evaluation_criterion_results_evaluation_id_ai_evaluations_id_fk"),
      erase: cascade("evaluation_criterion_results_evaluation_id_ai_evaluations_id_fk"),
      export: handled,
      accessExport: handled,
    },
    evaluation_jobs: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("evaluation_jobs_candidate_id_candidates_id_fk"),
      export: excluded("work queue"),
      accessExport: excluded("work queue"),
    },
    candidate_embeddings: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_embeddings_candidate_id_candidates_id_fk"),
      export: excluded("derived search vector of data already exported"),
      accessExport: excluded("derived search vector of data already exported"),
    },
    // Anonymization deletes the evaluation and keeps its reviews without the
    // note: criterion, verdicts, reviewer, version and date (evaluation_id
    // becomes null).
    evaluation_reviews: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("evaluation_reviews_application_id_applications_id_fk"),
      export: excluded(INTERNAL),
      accessExport: handled,
    },
    hiring_decisions: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("hiring_decisions_application_id_applications_id_fk"),
      export: excluded(INTERNAL),
      accessExport: handled,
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
  async export({ workspaceId, candidateId, applicationIds }) {
    const none = applicationIds.length === 0;
    const [evaluations, revisions, evidence] = await Promise.all([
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
    ]);
    // Free text from an evaluation can repeat private guidance.
    const viewer = "candidate_export";
    const shared = await shareableEvaluationText(evaluations, viewer);
    const snapshots = await shareableEvaluationText(
      revisions.map((row) => {
        // A stored revision is a whole evaluation row: without who ran it, or what
        // a person decided when they reviewed it.
        const own = Object.entries(row.snapshot as Record<string, unknown>).filter(
          ([key]) => key !== "generatedById" && !key.startsWith("reviewed"),
        );
        return Object.fromEntries(own) as { rubricId: string | null };
      }),
      viewer,
    );
    const sharedEvidence = await shareableEvaluationText(evidence, viewer);
    return {
      aiEvaluations: shared.map((row) => ({ ...row, rubricId: undefined })),
      aiEvaluationRevisions: revisions.map((row, index) => ({ ...row, snapshot: snapshots[index] })),
      evaluationEvidence: sharedEvidence.map((row) => ({ ...row, rubricId: undefined })),
    };
  },
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds, privateRubricIds } = context;
    const ofApplications = (table: typeof aiEvaluationRevisions | typeof evaluationReviews | typeof hiringDecisions) =>
      and(eq(table.workspaceId, workspaceId), inArray(table.applicationId, applicationIds));
    const theirEvaluations = db
      .select({ id: aiEvaluations.id })
      .from(aiEvaluations)
      .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, candidateId)));
    return [
      tableSection(context, "evaluations", {
        table: aiEvaluations,
        where: and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, candidateId)),
      }),
      tableSection(context, "evaluationRevisions", {
        table: aiEvaluationRevisions,
        where: ofApplications(aiEvaluationRevisions),
        flags: {
          columns: { snapshot: aiEvaluationRevisions.snapshot },
          of: (row) =>
            privateRubricIds.has(String((row.snapshot as { rubricId?: unknown } | null)?.rubricId)) ? ["private_criteria"] : [],
        },
      }),
      tableSection(context, "criterionResults", {
        table: evaluationCriterionResults,
        where: inArray(evaluationCriterionResults.evaluationId, theirEvaluations),
        // A result names no version of its own; its evaluation does.
        flags: { columns: {}, of: () => (privateRubricIds.size > 0 ? ["private_criteria"] : []) },
      }),
      tableSection(context, "criterionReviews", { table: evaluationReviews, where: ofApplications(evaluationReviews) }),
      tableSection(context, "decisions", { table: hiringDecisions, where: ofApplications(hiringDecisions) }),
    ];
  },
};
