import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1"
    ? describe
    : describe.skip;

import { activityEvents, aiEvaluationRevisions, aiEvaluations, db } from "@harly/db";
import { and, asc, eq, like } from "drizzle-orm";
import { persistCandidateEvaluation } from "./service";
import type { EvaluationMetadata, RulesRubric } from "@/lib/evaluation/rules";
import {
  createPipelineFixture,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

function evaluationInput(application: {
  id: string;
  workspaceId: string;
  candidateId: string;
  jobId: string;
}) {
  const rubric: RulesRubric = {
    version: "integration-rubric-v1",
    criteria: [
      {
        key: "python",
        label: "Python",
        type: "skill",
        importance: "required",
        weight: 1,
        aliases: ["python"],
      },
    ],
  };
  const metadata: EvaluationMetadata = {
    engineVersion: "rules-v5",
    parserVersion: "parser-v2",
    matcherVersion: "matcher-v2",
    scoringVersion: "scoring-v2",
    taxonomyVersion: "taxonomy-v1",
    criterionResultSchemaVersion: 2,
    referenceDate: "2026-01-01T00:00:00.000Z",
    evaluatedAt: "2026-01-01T00:00:00.000Z",
    totalCriteriaCount: 1,
    scoredCriteriaCount: 1,
    neutralEvidenceBaseline: 40,
    resumeSourceHash: "resume-hash",
    candidateFactsHash: "facts-hash",
    rubricHash: "rubric-hash",
    configuration: {
      evaluationMode: "balanced",
      modeTableVersion: "mode-thresholds-v1",
      neutralEvidenceBaseline: 40,
      requiredWeightFactor: 1,
      preferredWeightFactor: 0.5,
      knockoutSoftness: "hard",
      semanticThresholds: { equivalent: 0.85, related: 0.7 },
      tierThresholds: {
        strongYesMinScore: 85,
        strongYesMinCoverage: 80,
        strongYesMinConfidence: 75,
        yesMinScore: 70,
        yesMinCoverage: 65,
        maybeMinScore: 45,
      },
    },
  };
  const result = {
    score: 77,
    recommendation: "yes" as const,
    summary: "Round-trip integration evaluation.",
    strengths: ["Python"],
    gaps: [],
    criteria: [{ label: "Python", score: 80, evidence: "Python" }],
  };
  const base = {
    workspaceId: application.workspaceId,
    candidateId: application.candidateId,
    applicationId: application.id,
    jobId: application.jobId,
    source: "rules" as const,
    provider: "harly",
    modelId: "rules-v5",
    engine: "harly-rules",
    engineVersion: "rules-v5",
    rubricVersion: rubric.version,
    rubricSnapshot: rubric,
    result,
    criterionResults: [],
    candidateFactsSnapshot: { schemaVersion: 2, rawText: "Python" },
    skillProfilesSnapshot: { schemaVersion: 1, profiles: [] },
    evaluationMetadataSnapshot: metadata,
    criterionDetailsSnapshot: [],
    impactHighlightsSnapshot: [],
    evidenceCoverage: 100,
    confidence: 90,
    requiresHumanReview: false,
    usedResume: true,
    generatedById: null,
    inputFingerprintSource: { resumeText: "Python", rubric },
  } satisfies Parameters<typeof persistCandidateEvaluation>[0];
  return { base, result };
}

integration("evaluation persistence round trip", () => {
  // The test owns its data: a CI database starts empty, so it must not depend
  // on an application left behind by another suite.
  let fixture: PipelineFixture | undefined;

  afterAll(async () => {
    await fixture?.cleanup();
    await db.$client.end();
  });

  it("keeps snapshots, assigns the persisted id, and appends revisions", async () => {
    fixture = await createPipelineFixture();
    const stage = Object.values(fixture.stages)[0];
    expect(stage).toBeDefined();
    const { applicationId, candidateId } = await fixture.addApplication({
      stageId: stage!.id,
    });
    const application = {
      id: applicationId,
      workspaceId: fixture.workspaceId,
      candidateId,
      jobId: fixture.jobId,
    };

    const { base, result } = evaluationInput(application);

    const first = await persistCandidateEvaluation(base);
    const revisionsAfterFirst = await db
      .select({
        revision: aiEvaluationRevisions.revision,
        snapshot: aiEvaluationRevisions.snapshot,
      })
      .from(aiEvaluationRevisions)
      .where(eq(aiEvaluationRevisions.evaluationId, first.id));
    const second = await persistCandidateEvaluation({
      ...base,
      result: { ...result, score: 78 },
    });
    const [current] = await db
      .select({
        id: aiEvaluations.id,
        score: aiEvaluations.score,
        metadata: aiEvaluations.evaluationMetadataSnapshot,
        facts: aiEvaluations.candidateFactsSnapshot,
      })
      .from(aiEvaluations)
      .where(eq(aiEvaluations.id, second.id));
    const revisions = await db
      .select({
        evaluationId: aiEvaluationRevisions.evaluationId,
        revision: aiEvaluationRevisions.revision,
        snapshot: aiEvaluationRevisions.snapshot,
      })
      .from(aiEvaluationRevisions)
      .where(eq(aiEvaluationRevisions.evaluationId, second.id));

    expect(first.id).toBe(second.id);
    expect(current?.score).toBe(78);
    expect((current?.metadata as EvaluationMetadata).evaluationId).toBe(second.id);
    expect(current?.facts).toEqual(base.candidateFactsSnapshot);
    expect(revisions).toHaveLength(revisionsAfterFirst.length + 1);
    expect(revisions.at(-1)?.revision).toBe((revisionsAfterFirst.at(-1)?.revision ?? 0) + 1);
    expect((revisions.at(-1)?.snapshot as { score?: number }).score).toBe(77);
  });

  it("saves what a model answered with characters the database refuses", async () => {
    fixture ??= await createPipelineFixture();
    const stage = Object.values(fixture.stages)[0];
    const { applicationId, candidateId } = await fixture.addApplication({ stageId: stage!.id });
    const { base, result } = evaluationInput({ id: applicationId, workspaceId: fixture.workspaceId, candidateId, jobId: fixture.jobId });

    const saved = await persistCandidateEvaluation({
      ...base,
      result: { ...result, summary: "Solid\u0000 work \ud800here", strengths: ["Py\u0000thon"] },
      candidateFactsSnapshot: { schemaVersion: 2, rawText: "Py\u0000thon" },
    });

    const [row] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.id, saved.id));
    expect(row).toMatchObject({ summary: "Solid work here", strengths: ["Python"] });
  });

  it("records one timeline entry per distinct evaluation, with the stored score", async () => {
    fixture ??= await createPipelineFixture();
    const stage = Object.values(fixture.stages)[0];
    const { applicationId, candidateId } = await fixture.addApplication({
      stageId: stage!.id,
    });
    const { base, result } = evaluationInput({
      id: applicationId,
      workspaceId: fixture.workspaceId,
      candidateId,
      jobId: fixture.jobId,
    });
    const withActivity = {
      ...base,
      activity: { actorId: null, jobTitle: "Integration job" },
    };

    const first = await persistCandidateEvaluation(withActivity);
    // Regenerating with the same engine, rubric and input — including clicks
    // that land at the same time — is not a new evaluation.
    const repeats = await Promise.all([
      persistCandidateEvaluation(withActivity),
      persistCandidateEvaluation(withActivity),
    ]);
    const changedResult = { ...result, score: 41, recommendation: "no" as const };
    const changed = await persistCandidateEvaluation({ ...withActivity, result: changedResult });

    const events = await db
      .select({ type: activityEvents.type, metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, fixture.workspaceId),
          eq(activityEvents.entityId, applicationId),
          like(activityEvents.type, "evaluation.%"),
        ),
      )
      .orderBy(asc(activityEvents.createdAt));
    const revisions = await db
      .select({ revision: aiEvaluationRevisions.revision })
      .from(aiEvaluationRevisions)
      .where(eq(aiEvaluationRevisions.evaluationId, first.id));
    const [current] = await db
      .select({ score: aiEvaluations.score })
      .from(aiEvaluations)
      .where(eq(aiEvaluations.id, first.id));

    expect(first.changed).toBe(true);
    expect(repeats.map((repeat) => repeat.changed)).toEqual([false, false]);
    expect(repeats.map((repeat) => repeat.id)).toEqual([first.id, first.id]);
    expect(changed.changed).toBe(true);
    // One revision: the first evaluation, kept when the changed one replaced it.
    expect(revisions).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual([
      "evaluation.rules_generated",
      "evaluation.rules_generated",
    ]);
    expect(events.map((event) => (event.metadata as { score?: number }).score)).toEqual([
      result.score,
      changedResult.score,
    ]);
    // The latest timeline entry and the evaluation card read the same score.
    expect((events.at(-1)?.metadata as { score?: number }).score).toBe(current?.score);
  });
});
