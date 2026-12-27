/** The monthly token limit on every kind of call, and what the usage page shows. */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ai: true, workspaceId: "", userId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", async () => {
  const { resolveActorAccess, actorHoldsPermission } = await import("@/features/workspaces/actor-access");
  const context = async (permission: string) => {
    const access = await resolveActorAccess(state.workspaceId, state.userId);
    if (!access || !actorHoldsPermission(access, permission as never)) throw new Error("forbidden");
    return { organization: { id: state.workspaceId }, user: { id: state.userId, email: "a@example.test" } };
  };
  return {
    requirePermission: context,
    requireJobPermission: context,
    requireApplicationPermission: context,
    requireCandidatePermission: context,
    getRolePolicy: vi.fn(),
    can: async () => true,
  };
});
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

import { generateText, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { and, eq, sql } from "drizzle-orm";
import {
  aiEvaluations,
  aiUsageEvents,
  customRoles,
  db,
  jobHiringTeam,
  notifications,
  organization,
  workspaceSettings,
} from "@harly/db";

import { saveAiLimitsAction, testAiModelAction } from "@/features/ai-usage/actions";
import { getAiUsageReport } from "@/features/ai-usage/data";
import { evaluateApplicationForWorkflow, scheduleAutoScore } from "@/features/applications/auto-score";
import { generateAiEvaluationAction } from "@/features/candidates/ai-actions";
import { evaluateApplication } from "@/features/evaluations/evaluate";
import { monthlyBudget, reserveAiTokens } from "@/lib/ai/budget";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { meteredModel } from "@/lib/ai/metered";
import * as registry from "@/lib/ai/registry";
import { createEvaluationFixture, FAKE_AI_CONFIG, fakeModel, verdictAnswer } from "@/test-support/evaluation-fixture";
import { addMember } from "@/test-support/member-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

const QUOTE = "Built Python services handling payments";

integration("monthly AI token limit", () => {
  const workspaces: string[] = [];
  beforeEach(() => {
    fakeModel.reset();
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: QUOTE } });
    state.ai = true;
  });
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function setup() {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    const userId = await addMember(fixture.workspaceId, "owner", "owner");
    Object.assign(state, { workspaceId: fixture.workspaceId, userId });
    await fixture.publishRubric([{ key: "python", label: "Python" }]);
    const config = { ...FAKE_AI_CONFIG, healthWorkspaceId: fixture.workspaceId };
    return { ...fixture, userId, config };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const settings = (workspaceId: string, values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db.update(workspaceSettings).set(values).where(eq(workspaceSettings.organizationId, workspaceId));
  const rows = (workspaceId: string) =>
    db.select().from(aiUsageEvents).where(eq(aiUsageEvents.workspaceId, workspaceId));
  const spend = (workspaceId: string, tokens: number, extra: Partial<typeof aiUsageEvents.$inferInsert> = {}) =>
    db.insert(aiUsageEvents).values({
      workspaceId,
      surface: "score",
      provider: "openai",
      modelId: "fake-model",
      promptTokens: tokens,
      completionTokens: 0,
      ...extra,
    });
  const ask = (fx: Setup, surface = "test") =>
    generateText({ model: meteredModel(fx.config, { surface }), prompt: "hello there", maxRetries: 0 });
  const reserve = (workspaceId: string, tokens: number, extra: { now?: Date; admitted?: boolean } = {}) =>
    reserveAiTokens({
      workspaceId,
      surface: "test",
      provider: "openai",
      modelId: "fake-model",
      estimate: { promptTokens: tokens, completionTokens: 0 },
      ...extra,
    });

  it("changes nothing without a limit: one row with what the provider reported", async () => {
    const fx = await setup();
    await spend(fx.workspaceId, 50_000_000);
    await ask(fx);
    const mine = (await rows(fx.workspaceId)).filter((row) => row.surface === "test");
    expect(mine).toMatchObject([{ promptTokens: 100, completionTokens: 20 }]);
    expect(await reserve(fx.workspaceId, 10)).toBeNull();
    expect(await monthlyBudget(fx.workspaceId)).toBeNull();
  });

  it("reconciles the reservation, and estimates when the provider reports nothing", async () => {
    const fx = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 100_000 });
    await ask(fx);
    const silent = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: "x".repeat(400) }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const spy = vi.spyOn(registry, "getModel").mockReturnValueOnce(silent);
    await ask(fx, "local");
    spy.mockRestore();
    const stored = await rows(fx.workspaceId);
    expect(stored.find((row) => row.surface === "test")).toMatchObject({ promptTokens: 100, completionTokens: 20 });
    const local = stored.find((row) => row.surface === "estimated:local")!;
    expect(local.promptTokens).toBeGreaterThan(0);
    expect(local.completionTokens).toBeGreaterThanOrEqual(100);
    expect(stored).toHaveLength(2);
  });

  it("admits exactly what fits when calls arrive together, per workspace", async () => {
    const fx = await setup();
    const other = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 1_000 });
    await settings(other.workspaceId, { aiMonthlyTokenLimit: 1_000 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => reserve(fx.workspaceId, 300)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) if (r.status === "rejected") expect(isAiLimitError(r.reason)).toBe(true);
    // Another workspace spends its own limit.
    await expect(reserve(other.workspaceId, 900)).resolves.not.toBeNull();
    // A process that dies before reconciling leaves the estimate counted.
    expect(await monthlyBudget(fx.workspaceId)).toMatchObject({ used: 900, left: 100 });
    expect((await rows(fx.workspaceId)).every((row) => row.surface === "reserved:test")).toBe(true);
  });

  it("releases a refused call, keeps a timed out one, and never calls the model past the limit", async () => {
    const fx = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 100_000 });
    const failing = (name: string) =>
      new MockLanguageModelV4({
        doGenerate: async () => {
          throw Object.assign(new Error("no"), { name });
        },
      });
    const spy = vi.spyOn(registry, "getModel").mockReturnValueOnce(failing("APICallError"));
    await expect(ask(fx, "refused")).rejects.toThrow();
    spy.mockReturnValueOnce(failing("TimeoutError"));
    await expect(ask(fx, "slow")).rejects.toThrow();
    spy.mockRestore();
    expect((await rows(fx.workspaceId)).map((row) => row.surface)).toEqual(["reserved:slow"]);

    await spend(fx.workspaceId, 100_000);
    await expect(ask(fx)).rejects.toSatisfy(isAiLimitError);
    expect(fakeModel.prompts).toHaveLength(0);
  });

  it("counts a stream and holds no connection or lock while the model answers", async () => {
    const fx = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 100_000 });
    let open = 0;
    let duringCall = -1;
    let lockFree = false;
    const real = db.transaction.bind(db);
    const transactions = vi.spyOn(db, "transaction").mockImplementation(async (work, options) => {
      open += 1;
      try {
        return await real(work, options);
      } finally {
        open -= 1;
      }
    });
    fakeModel.meanwhile = async () => {
      duringCall = open;
      const [row] = (await db.execute(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${`ai-budget:${fx.workspaceId}`}, 0)) as free`,
      )) as unknown as Array<{ free: boolean }>;
      lockFree = row!.free;
    };
    await ask(fx);
    transactions.mockRestore();
    expect({ duringCall, lockFree }).toEqual({ duringCall: 0, lockFree: true });

    const streaming = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "1" });
            controller.enqueue({ type: "text-delta", id: "1", delta: "hello" });
            controller.enqueue({ type: "text-end", id: "1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 3, text: 3, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      }),
    });
    const spy = vi.spyOn(registry, "getModel").mockReturnValueOnce(streaming);
    const result = streamText({ model: meteredModel(fx.config, { surface: "chat" }), prompt: "hi" });
    for await (const chunk of result.textStream) expect(chunk).toBe("hello");
    spy.mockRestore();
    await vi.waitFor(async () =>
      expect((await rows(fx.workspaceId)).find((row) => row.surface === "chat")).toMatchObject({
        promptTokens: 7,
        completionTokens: 3,
      }),
    );
  });

  it("starts the month at midnight in the workspace time zone and follows a changed limit", async () => {
    const fx = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 1_000, timezone: "Pacific/Auckland" });
    // 31 January 11:30 UTC is already 1 February in Auckland.
    await spend(fx.workspaceId, 400, { createdAt: new Date("2027-01-31T10:30:00Z") });
    await spend(fx.workspaceId, 700, { createdAt: new Date("2027-01-31T11:30:00Z") });
    const now = new Date("2027-02-02T00:00:00Z");
    expect(await monthlyBudget(fx.workspaceId, db, now)).toMatchObject({ used: 700, monthKey: "2027-02" });
    await expect(reserve(fx.workspaceId, 400, { now })).rejects.toSatisfy(isAiLimitError);
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 2_000 });
    await expect(reserve(fx.workspaceId, 400, { now })).resolves.not.toBeNull();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 500 });
    await expect(reserve(fx.workspaceId, 1, { now })).rejects.toSatisfy(isAiLimitError);
    // Work already let through is counted, not refused.
    await expect(reserve(fx.workspaceId, 1, { now, admitted: true })).resolves.not.toBeNull();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: null });
    await expect(reserve(fx.workspaceId, 1, { now })).resolves.toBeNull();
  });

  it("tells owners once at the warning level and once at the limit", async () => {
    const fx = await setup();
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 1_000 });
    const sent = async () =>
      (await db.select().from(notifications).where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.userId, fx.userId))))
        .map((n) => n.title)
        .sort();
    await reserve(fx.workspaceId, 500);
    expect(await sent()).toHaveLength(0);
    await reserve(fx.workspaceId, 350);
    await reserve(fx.workspaceId, 10);
    expect(await sent()).toHaveLength(1);
    await expect(reserve(fx.workspaceId, 500)).rejects.toThrow();
    await expect(reserve(fx.workspaceId, 500)).rejects.toThrow();
    expect(await sent()).toEqual([expect.stringContaining("80%"), expect.stringContaining("is reached")]);
  });

  async function atTheLimit(fx: Setup) {
    await settings(fx.workspaceId, { aiMonthlyTokenLimit: 1 });
    await spend(fx.workspaceId, 10);
    fakeModel.prompts = [];
  }
  const stored = async (applicationId: string) =>
    (await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, applicationId)))[0];

  it("scores a new application by the rules, marked, and never replaces an AI score", async () => {
    const fx = await setup();
    const scored = await fx.addCandidate();
    await scheduleAutoScore(scored.applicationId, fx.workspaceId);
    const before = await stored(scored.applicationId);
    expect(before).toMatchObject({ source: "ai" });

    await atTheLimit(fx);
    const fresh = await fx.addCandidate();
    await scheduleAutoScore(fresh.applicationId, fx.workspaceId);
    expect(await stored(fresh.applicationId)).toMatchObject({
      source: "rules",
      requiresHumanReview: true,
      evaluationMetadataSnapshot: expect.objectContaining({ aiLimitReached: true }),
    });

    await scheduleAutoScore(scored.applicationId, fx.workspaceId);
    expect(await generateAiEvaluationAction({ applicationId: scored.applicationId })).toEqual({
      success: false,
      error: "evaluationKept",
    });
    expect(await stored(scored.applicationId)).toMatchObject({ source: "ai", score: before!.score, updatedAt: before!.updatedAt });
    expect(fakeModel.prompts).toHaveLength(0);
  });

  it("says so to a person, fails an automation step, and shows rules in a preview", async () => {
    const fx = await setup();
    const { applicationId } = await fx.addCandidate();
    await atTheLimit(fx);

    // A run is told too, so it pauses instead of scoring with the rules.
    await expect(
      evaluateApplication({ workspaceId: fx.workspaceId, applicationId, actor: null, trigger: "run" }),
    ).rejects.toSatisfy(isAiLimitError);

    const workflow = await evaluateApplicationForWorkflow({ workspaceId: fx.workspaceId, applicationId });
    expect(workflow).toMatchObject({ success: false, error: expect.stringContaining("token limit") });
    expect(await stored(applicationId)).toBeUndefined();

    const preview = await evaluateApplication({
      workspaceId: fx.workspaceId,
      applicationId,
      actor: null,
      trigger: "preview",
    });
    expect(preview).toMatchObject({ source: "rules", aiLimitReached: true });

    expect(await generateAiEvaluationAction({ applicationId })).toMatchObject({
      success: true,
      source: "rules",
      aiLimitReached: true,
    });
    expect(fakeModel.prompts).toHaveLength(0);
  });

  it("reports the month without names of jobs outside the viewer's scope", async () => {
    const fx = await setup();
    const other = await setup();
    Object.assign(state, { workspaceId: fx.workspaceId, userId: fx.userId });
    const { applicationId } = await fx.addCandidate();
    await scheduleAutoScore(applicationId, fx.workspaceId);
    const second = (await fx.addJob()).jobId;
    await spend(fx.workspaceId, 5_000, { jobId: second, surface: "score_support", modelId: "gpt-5.4-mini" });
    await spend(fx.workspaceId, 30, { surface: "reserved:chat" });
    await spend(fx.workspaceId, 40, { surface: "estimated:chat" });
    await spend(other.workspaceId, 999_999);

    const all = await getAiUsageReport();
    expect(all.surfaces.map((s) => s.surface)).toContain("score");
    expect(all.total.tokens).toBeLessThan(999_999);
    expect(all.total).toMatchObject({ reserved: 30, estimated: 40 });
    expect(all.secondCheck.tokens).toBeGreaterThanOrEqual(5_000);
    expect(all.surfaces.find((s) => s.surface === "chat")).toMatchObject({ tokens: 70, calls: 2 });
    expect(all.jobs.map((j) => j.id).sort()).toEqual([fx.jobId, second].sort());
    expect(all.evaluations).toEqual({ ai: 1, rules: 0, rulesAtLimit: 0 });
    expect(all.months).toHaveLength(12);
    expect(all.months.at(-1)!.tokens).toBe(all.total.tokens);
    expect(JSON.stringify(all)).not.toMatch(/Sam|Sample/);

    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "settings-assigned",
      name: "Settings, assigned jobs",
      permissions: ["settings:edit"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    const scoped = await addMember(fx.workspaceId, "settings-assigned", "scoped");
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: scoped, role: "recruiter" });
    // A job with no hiring team is open to everyone: give the other one a team.
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: second, userId: fx.userId, role: "recruiter" });
    state.userId = scoped;
    const report = await getAiUsageReport();
    expect(report.jobs.map((j) => j.id)).toEqual([fx.jobId]);
    expect(report.otherJobs.tokens).toBe(5_000);
    expect(report.total.tokens).toBe(all.total.tokens);
  });

  it("refuses the page and the settings without settings:edit, and stores valid limits only", async () => {
    const fx = await setup();
    state.userId = await addMember(fx.workspaceId, "recruiter", "recruiter");
    await expect(getAiUsageReport()).rejects.toThrow("forbidden");
    await expect(saveAiLimitsAction({ monthlyTokenLimit: 5, concurrency: null })).rejects.toThrow("forbidden");
    await expect(testAiModelAction()).rejects.toThrow("forbidden");

    state.userId = fx.userId;
    expect(await saveAiLimitsAction({ monthlyTokenLimit: 0, concurrency: null })).toMatchObject({ ok: false });
    expect(await saveAiLimitsAction({ monthlyTokenLimit: 10, concurrency: 65 })).toMatchObject({ ok: false });
    expect(await saveAiLimitsAction({ monthlyTokenLimit: 10, concurrency: 2 })).toEqual({ ok: true });
    expect(await getAiUsageReport()).toMatchObject({ limit: 10, concurrency: 2 });
  });

  it("tests the model with made-up material, also with the month spent", async () => {
    const fx = await setup();
    await fx.addCandidate();
    await atTheLimit(fx);
    fakeModel.respond = verdictAnswer({ stock: { status: "met", quote: "Kept the stock records" } });
    expect(await testAiModelAction()).toMatchObject({ ok: true, reportsUsage: true });
    expect(fakeModel.prompts.join("\n")).toContain("Warehouse Coordinator");
    expect(fakeModel.prompts.join("\n")).not.toContain("Sam Sample");
    expect((await rows(fx.workspaceId)).some((row) => row.surface === "connection_test")).toBe(true);
  });
});
