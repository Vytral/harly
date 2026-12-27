/**
 * Results for jobs WITHOUT published criteria. Recorded against the 0.6.4
 * pipeline (three copies) before `evaluateApplication` replaced it: scores,
 * stored rows, activity, events and automation conditions must not move.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ai: false, userId: "", workspaceId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireApplicationPermission: async () => ({
    organization: { id: state.workspaceId },
    user: { id: state.userId, email: "actor@example.test" },
  }),
  requireCandidatePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  getRolePolicy: vi.fn(),
}));
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getWorkspaceAiConfig: async () => (state.ai ? fixture.FAKE_AI_CONFIG : null) };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getModel: () => fixture.fakeLanguageModel() };
});
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { eq } from "drizzle-orm";
import { db, organization } from "@harly/db";

import { evaluateApplicationForWorkflow, scheduleAutoScore } from "@/features/applications/auto-score";
import { generateAiEvaluationAction } from "@/features/candidates/ai-actions";
import { evaluateConditions, loadConditionContext } from "@/features/automations/conditions";
import {
  createEvaluationFixture,
  fakeModel,
  storedState,
} from "@/test-support/evaluation-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

integration("evaluations of jobs without published criteria", () => {
  const workspaces: string[] = [];
  beforeEach(() => fakeModel.reset());
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function setup(ai: boolean) {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    Object.assign(state, { ai, userId: fixture.userId, workspaceId: fixture.workspaceId });
    const application = await fixture.addCandidate({ answer: "Yes, two weekends a month." });
    return { fixture, ...application };
  }

  async function snapshot(workspaceId: string, applicationId: string) {
    const stored = await storedState(workspaceId, applicationId);
    const row = stored.row!;
    const context = await loadConditionContext({ workspaceId, applicationId, candidateId: null, trigger: {} });
    const matches = (field: string, op: "gte" | "eq", value: unknown) =>
      evaluateConditions([{ type: "leaf", field: { kind: "ai", path: field }, op, value } as never], context).matched;
    return {
      row: {
        source: row.source,
        provider: row.provider,
        modelId: row.modelId,
        engine: row.engine,
        engineVersion: row.engineVersion,
        rubricVersion: row.rubricVersion,
        inputHash: row.inputHash,
        outputHash: row.outputHash,
        score: row.score,
        recommendation: row.recommendation,
        evidenceCoverage: row.evidenceCoverage,
        confidence: row.confidence,
        requiresHumanReview: row.requiresHumanReview,
        summary: row.summary,
        strengths: row.strengths,
        gaps: row.gaps,
        criteria: row.criteria,
      },
      results: stored.results.map((r) => ({
        key: r.criterionKey,
        status: r.status,
        score: r.score,
        weight: r.weight,
        evidence: r.evidence,
        confidence: r.confidence,
      })),
      rubrics: stored.rubrics.map((r) => ({ status: r.status, version: r.version })),
      activity: stored.activity.map((a) => ({
        type: a.type,
        byActor: a.actorId !== null,
        metadata: a.metadata,
      })),
      events: stored.events.map((e) => {
        const evaluation = (e.payload as { evaluation: Record<string, unknown> }).evaluation;
        return {
          name: e.eventName,
          payloadKeys: Object.keys(e.payload as object).sort(),
          evaluation: { ...evaluation, id: evaluation.id === row.id },
        };
      }),
      conditions: {
        scoreAtLeast50: matches("score", "gte", 50),
        recommendationIsStored: matches("recommendation", "eq", row.recommendation),
      },
    };
  }

  for (const ai of [false, true]) {
    const engine = ai ? "AI" : "rules";

    it(`workflow entry, ${engine}`, async () => {
      const { fixture, applicationId } = await setup(ai);
      const result = await evaluateApplicationForWorkflow({
        workspaceId: fixture.workspaceId,
        applicationId,
        actorUserId: fixture.userId,
      });
      expect({ success: result.success, score: result.score, recommendation: result.recommendation }).toMatchSnapshot();
      expect(await snapshot(fixture.workspaceId, applicationId)).toMatchSnapshot();
    });

    it(`auto entry, ${engine}`, async () => {
      const { fixture, applicationId } = await setup(ai);
      await scheduleAutoScore(applicationId, fixture.workspaceId);
      expect(await snapshot(fixture.workspaceId, applicationId)).toMatchSnapshot();
    });

    it(`manual entry, ${engine}: same input writes nothing`, async () => {
      const { fixture, applicationId } = await setup(ai);
      expect(await generateAiEvaluationAction({ applicationId })).toMatchSnapshot();
      expect(await snapshot(fixture.workspaceId, applicationId)).toMatchSnapshot();
      expect(await generateAiEvaluationAction({ applicationId })).toMatchSnapshot();
      expect((await storedState(fixture.workspaceId, applicationId)).activity).toHaveLength(1);
    });

    if (ai) {
      it("sends the same prompt to the model", async () => {
        const { applicationId } = await setup(ai);
        await generateAiEvaluationAction({ applicationId });
        expect(fakeModel.prompts[0]!.replace(/\b[0-9a-f]{12,}\b/g, "NONCE")).toMatchSnapshot();
      });
    }
  }

  it("falls back to the rules when the provider fails", async () => {
    const { fixture, applicationId } = await setup(true);
    fakeModel.respond = () => {
      throw new Error("provider down");
    };
    expect(await generateAiEvaluationAction({ applicationId })).toMatchSnapshot();
    expect(await snapshot(fixture.workspaceId, applicationId)).toMatchSnapshot();
  });
});
