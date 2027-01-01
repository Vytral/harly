/** Jobs with a published scoring-criteria version (defects B1-B5 and B9). */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ai: true }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return {
    getWorkspaceAiConfig: async (workspaceId: string) =>
      state.ai ? { ...fixture.FAKE_AI_CONFIG, healthWorkspaceId: workspaceId } : null,
  };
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

import { evaluateApplicationForWorkflow } from "@/features/applications/auto-score";
import {
  createEvaluationFixture,
  fakeModel,
  storedState,
  usageEvents,
  verdictAnswer,
} from "@/test-support/evaluation-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

const PYTHON_QUOTE = "Built Python services handling payments";

integration("evaluations against published criteria", () => {
  const workspaces: string[] = [];
  beforeEach(() => {
    fakeModel.reset();
    state.ai = true;
  });
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function evaluate(
    criteria: Parameters<Awaited<ReturnType<typeof createEvaluationFixture>>["publishRubric"]>[0],
  ) {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    const rubricId = await fixture.publishRubric(criteria);
    const { applicationId } = await fixture.addCandidate();
    const result = await evaluateApplicationForWorkflow({ workspaceId: fixture.workspaceId, applicationId });
    expect(result.error).toBeUndefined();
    return { fixture, rubricId, applicationId, ...(await storedState(fixture.workspaceId, applicationId)) };
  }

  const two = [
    { key: "python", label: "Python", importance: "required", weight: 75 },
    { key: "kubernetes", label: "Kubernetes", weight: 25 },
  ];
  const twoVerdicts = verdictAnswer({
    python: { status: "met", quote: PYTHON_QUOTE },
    kubernetes: { status: "not_met", quote: "Ran PostgreSQL migrations without downtime" },
  });

  for (const ai of [true, false]) {
    it(`B1: stores the published version id, no copy (${ai ? "AI" : "rules"})`, async () => {
      state.ai = ai;
      fakeModel.respond = twoVerdicts;
      const stored = await evaluate(two);
      expect(stored.row!.rubricId).toBe(stored.rubricId);
      expect(stored.row!.rubricVersion).toBe("job-rubric-v1");
      expect(stored.rubrics.map((r) => r.status)).toEqual(["published"]);
    });
  }

  it("B2: AI criterion rows are keyed by criterion and carry its weight", async () => {
    fakeModel.respond = twoVerdicts;
    const stored = await evaluate(two);
    expect(stored.results.map((r) => [r.criterionKey, r.weight, r.status, r.quoteVerified])).toEqual([
      ["kubernetes", 25, "not_met", true],
      ["python", 75, "met", true],
    ]);
  });

  it("B3: the model is told about exclusions, minimums, synonyms and private guidance", async () => {
    await evaluate([
      { key: "cobol", label: "COBOL maintenance", excluded: true, isKnockout: true, importance: "required" },
      {
        key: "years",
        label: "Backend experience",
        type: "experience_years",
        minimumValue: 7,
        aliases: ["server side"],
        description: "CANARY-GUIDANCE count only paid work",
        isPrivate: true,
      },
    ]);
    const prompt = fakeModel.prompts.join("\n");
    expect(prompt).toContain("Disqualifier");
    expect(prompt).toContain("at least 7 years");
    expect(prompt).toContain("server side");
    expect(prompt).toContain("CANARY-GUIDANCE count only paid work");
  });

  it("B4: the server computes the score from weights, not the model", async () => {
    fakeModel.respond = twoVerdicts;
    const stored = await evaluate(two);
    expect(stored.row!.score).toBe(75);
  });

  it("B4: every criterion is sent and stored, in chunks past fifteen", async () => {
    const many = Array.from({ length: 33 }, (_, index) => ({ key: `c${index + 1}`, label: `Criterion ${index + 1}` }));
    fakeModel.respond = verdictAnswer({});
    const stored = await evaluate(many);
    expect(fakeModel.prompts).toHaveLength(3);
    expect(stored.results).toHaveLength(33);
    expect(stored.row!.score).toBeNull();
    expect(stored.row!.recommendation).toBe("needs_information");
  });

  it("B5: an AI evaluation with an unanswered must-have asks for a person", async () => {
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: PYTHON_QUOTE } });
    const stored = await evaluate([
      { key: "python", label: "Python", weight: 75 },
      { key: "clearance", label: "Security clearance", importance: "required", weight: 25 },
    ]);
    expect(stored.row!.requiresHumanReview).toBe(true);
    expect(stored.row!.recommendation).toBe("needs_information");
    expect(stored.row!.score).toBe(100);
  });

  it("B9: scoring usage records the workspace and the job", async () => {
    fakeModel.respond = twoVerdicts;
    const stored = await evaluate(two);
    const rows = await usageEvents("fake-model", 2, stored.fixture.workspaceId);
    const usage = rows.find((row) => row.surface === "score");
    expect(usage).toMatchObject({ workspaceId: stored.fixture.workspaceId, jobId: stored.fixture.jobId, surface: "score" });
  });
});
