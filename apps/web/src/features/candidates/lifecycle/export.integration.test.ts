import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it, vi } from "vitest";

import * as t from "@harly/db";
import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { buildCandidateDataExport } from "../../privacy/candidate-export";
import { OMITTED_TEXT_NOTE } from "./evaluation-export";

const GUIDANCE = "zebraguidance";

describe.skipIf(!runPipelineIntegration)("export of an evaluation against private criteria", () => {
  const fixtures: PipelineFixture[] = [];
  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  /** A published version with a fake private guidance, paraphrased by every free text. */
  async function evaluated(isPrivate: boolean) {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    const workspaceId = fx.workspaceId;
    const { candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const text = `Lacks the ${GUIDANCE}`;
    const rubricId = randomUUID();
    await db.insert(t.evaluationRubrics).values({ id: rubricId, workspaceId, jobId: fx.jobId, version: 1, status: "published", configHash: "x" });
    await db.insert(t.evaluationCriteria).values({ rubricId, key: "craft", label: "Craft", type: "custom", weight: 1, description: GUIDANCE, isPrivate });
    const criterion = { key: "craft", label: "Craft", status: "partially_met", score: null, evidence: "I built the thing", missing: text, matchMethod: text };
    const row = {
      workspaceId,
      candidateId,
      applicationId,
      jobId: fx.jobId,
      rubricId,
      provider: "x",
      modelId: "x",
      score: null,
      recommendation: "needs_information" as const,
      summary: text,
      strengths: [text],
      gaps: [text],
      criteria: [criterion],
      criterionDetailsSnapshot: [criterion] as never,
      rubricSnapshot: { criteria: [{ key: "craft", label: "Craft", description: GUIDANCE }] } as never,
    };
    const [evaluation] = await db.insert(t.aiEvaluations).values(row).returning();
    await db.insert(t.aiEvaluationRevisions).values({ workspaceId, applicationId, evaluationId: evaluation!.id, revision: 1, snapshot: { ...row, generatedById: fx.userId } });
    await db.insert(t.evaluationCriterionResults).values({ evaluationId: evaluation!.id, criterionKey: "craft", label: "Craft", status: "partially_met", evidence: "I built the thing", missingReason: text });
    const exported = await buildCandidateDataExport({ candidateId, workspaceId });
    return { exported: exported as Record<string, Array<Record<string, unknown>>>, userId: fx.userId };
  }

  it("keeps names, results and the candidate's words, and nothing written from the guidance", async () => {
    const { exported, userId } = await evaluated(true);
    const json = JSON.stringify(exported);
    expect(json).not.toContain(GUIDANCE);
    expect(json).not.toContain(userId);
    const result = { label: "Craft", status: "partial", score: null, evidence: "I built the thing" };
    expect(exported.aiEvaluations![0]).toMatchObject({ summary: null, strengths: [], gaps: [], criteria: [result], textOmitted: OMITTED_TEXT_NOTE });
    expect(exported.aiEvaluationRevisions![0]!.snapshot).toMatchObject({ summary: null, criteria: [result] });
    expect(exported.evaluationEvidence![0]).toMatchObject({ label: "Craft", status: "partial", evidence: "I built the thing", missingReason: null });
  });

  it("keeps today's fields without private criteria, never the guidance itself", async () => {
    const { exported, userId } = await evaluated(false);
    const text = `Lacks the ${GUIDANCE}`;
    expect(exported.aiEvaluations![0]).toMatchObject({ summary: text, strengths: [text], gaps: [text] });
    expect(exported.aiEvaluations![0]).not.toHaveProperty("textOmitted");
    expect(exported.evaluationEvidence![0]).toMatchObject({ status: "partially_met", missingReason: text });
    const snapshot = exported.aiEvaluationRevisions![0]!.snapshot as { rubricSnapshot: unknown };
    expect(snapshot.rubricSnapshot).toEqual({ criteria: [{ key: "craft", label: "Craft" }] });
    expect(JSON.stringify(exported)).not.toContain(userId);
  });
});
