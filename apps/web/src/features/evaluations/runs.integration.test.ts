/** Re-evaluation runs: scope, claims, limits, pause, resume and what they emit. */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ai: true,
  workspaceId: "",
  userId: "",
  forbidden: false,
  canSeeCandidates: true,
  onPrompt: null as null | (() => Promise<void>),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => {
  const context = async () => {
    if (state.forbidden) throw new Error("forbidden");
    return { organization: { id: state.workspaceId }, user: { id: state.userId, email: "a@example.test" } };
  };
  return {
    requireApplicationPermission: context,
    requireJobPermission: async (permission: string, jobId: string) => {
      const found = await context();
      const [job] = await db.select({ workspaceId: jobs.workspaceId }).from(jobs).where(eq(jobs.id, jobId));
      if (job?.workspaceId !== state.workspaceId) throw new Error("not assigned");
      return found;
    },
    requireCandidatePermission: context,
    getRolePolicy: vi.fn(),
    can: async () => state.canSeeCandidates,
  };
});
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getWorkspaceAiConfig: async () => (state.ai ? fixture.FAKE_AI_CONFIG : null) };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return {
    getModel: () => {
      const model = fixture.fakeLanguageModel();
      const answer = model.doGenerate.bind(model);
      model.doGenerate = async (options) => {
        await state.onPrompt?.();
        return answer(options);
      };
      return model;
    },
  };
});
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { and, eq, inArray } from "drizzle-orm";
import {
  aiEvaluations,
  aiUsageEvents,
  applications,
  candidates,
  db,
  domainEventOutbox,
  evaluationJobs,
  evaluationReviews,
  evaluationRubrics,
  evaluationRuns,
  jobs,
  member,
  organization,
  workspaceSettings,
  notifications,
} from "@harly/db";

import { claimRunJob, processEvaluationRuns } from "@/features/evaluations/run-worker";
import { cancelRun, estimateRun, listRunProblems, listRuns, pauseRun, resumeRun, startRun } from "@/features/evaluations/runs";
import { claimedByQueue } from "@/test-support/evaluation-fixture";
import { bulkGenerateAiEvaluationsForJobAction } from "@/features/candidates/ai-actions";
import { createEvaluationFixture, fakeModel, verdictAnswer } from "@/test-support/evaluation-fixture";
import { addMember } from "@/test-support/member-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

const QUOTE = "Built Python services handling payments";
const good = verdictAnswer({ python: { status: "met", quote: QUOTE } });

integration("re-evaluation runs", () => {
  const workspaces: string[] = [];
  beforeEach(async () => {
    fakeModel.reset();
    fakeModel.respond = good;
    Object.assign(state, { ai: true, forbidden: false, canSeeCandidates: true, onPrompt: null });
    // A tick looks at every active run: end the ones earlier tests left.
    await cancelEarlierRuns();
  });
  async function cancelEarlierRuns() {
    if (workspaces.length === 0) return;
    await db.update(evaluationRuns).set({ status: "canceled" }).where(inArray(evaluationRuns.workspaceId, workspaces));
  }
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function setup(people = 2, options: { criteria?: boolean } = {}) {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    const userId = await addMember(fixture.workspaceId, "owner", "owner");
    Object.assign(state, { workspaceId: fixture.workspaceId, userId });
    const rubricId =
      options.criteria === false ? null : await fixture.publishRubric([{ key: "python", label: "Python" }]);
    const added = [];
    for (let i = 0; i < people; i++) added.push(await fixture.addCandidate());
    const start = async (input: Parameters<typeof startRun>[1] = {}) => {
      const result = await startRun(fixture.jobId, input);
      if (!result.ok) throw new Error(result.reason);
      return result;
    };
    const summary = async () => {
      Object.assign(state, { workspaceId: fixture.workspaceId, userId });
      const result = await listRuns(fixture.jobId);
      if (!result.ok) throw new Error(result.reason);
      return result.runs[0]!;
    };
    const items = () => db.select().from(evaluationJobs).where(eq(evaluationJobs.workspaceId, fixture.workspaceId));
    const events = (name: string) =>
      db
        .select({ payload: domainEventOutbox.payload })
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.workspaceId, fixture.workspaceId), eq(domainEventOutbox.eventName, name)));
    return { fixture, userId, rubricId, people: added, start, summary, items, events };
  }

  const tick = (input: Partial<Parameters<typeof processEvaluationRuns>[0]> = {}) =>
    processEvaluationRuns({ workerId: `w-${Math.random()}`, ...input });

  async function limit(workspaceId: string, values: Partial<typeof workspaceSettings.$inferInsert>) {
    await db.update(workspaceSettings).set(values).where(eq(workspaceSettings.organizationId, workspaceId));
  }

  it("pauses when the call itself does not fit, instead of scoring with the rules", async () => {
    const { fixture, start, items } = await setup(1);
    const { runId } = await start();
    // Room for the claim's own check, none for the model call.
    await limit(fixture.workspaceId, { aiMonthlyTokenLimit: 100_000 });
    await db.update(evaluationRuns).set({ estimatedTokens: 1 }).where(eq(evaluationRuns.id, runId));
    await db.insert(aiUsageEvents).values({
      workspaceId: fixture.workspaceId,
      surface: "chat",
      provider: "openai",
      modelId: "fake-model",
      promptTokens: 99_990,
      completionTokens: 0,
    });
    await tick();
    expect(await items()).toMatchObject([{ status: "paused", lastError: "limit" }]);
    expect(fakeModel.prompts).toHaveLength(0);
    expect(await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId))).toHaveLength(0);
  });

  it("estimates people, both AI calls, a token range and the limit left, and writes nothing", async () => {
    const { fixture, items } = await setup(3);
    await limit(fixture.workspaceId, { aiMonthlyTokenLimit: 1_000_000 });
    const result = await estimateRun(fixture.jobId);
    expect(result).toMatchObject({
      ok: true,
      estimate: {
        people: 3,
        engine: "ai",
        rubricVersion: 1,
        aiCalls: { min: 3, max: 6 },
        budget: { limit: 1_000_000, used: 0, left: 1_000_000 },
        activeRunId: null,
      },
    });
    const { tokens } = (result as { estimate: { tokens: { min: number; max: number } } }).estimate;
    expect(tokens.max).toBeGreaterThan(tokens.min);
    expect(await items()).toEqual([]);

    state.ai = false;
    expect(await estimateRun(fixture.jobId)).toMatchObject({
      estimate: { engine: "rules", modelId: null, aiCalls: { min: 0, max: 0 }, tokens: { max: 0 }, budget: null },
    });
  });

  it("publishing alone starts nothing, and a run evaluates active applications only unless asked", async () => {
    const { fixture, people, start, summary, events } = await setup(3);
    expect(await db.select().from(evaluationRuns).where(eq(evaluationRuns.workspaceId, fixture.workspaceId))).toEqual([]);
    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, people[0]!.applicationId));

    expect(await start()).toMatchObject({ total: 2 });
    expect(await tick()).toMatchObject({ claimed: 2, succeeded: 2, failed: 0 });
    expect(await summary()).toMatchObject({ status: "completed", total: 2, counts: { done: 2, waiting: 0 } });
    const scored = await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId));
    expect(scored.map((row) => row.applicationId).sort()).toEqual(
      [people[1]!.applicationId, people[2]!.applicationId].sort(),
    );

    // One announcement for the run, nothing per application.
    expect(await events("evaluation.completed")).toEqual([]);
    const completed = await events("evaluation_run.completed");
    expect(completed.map((event) => event.payload)).toEqual([
      expect.objectContaining({ job: { id: fixture.jobId }, total: 2, failed: 0, fellBack: 0 }),
    ]);
    await tick();
    expect(await events("evaluation_run.completed")).toHaveLength(1);

    expect(await start({ includeClosed: true })).toMatchObject({ total: 3 });
  });

  it("lists what did not change when the same rules run again", async () => {
    state.ai = false;
    const { start, summary } = await setup(2);
    await start();
    await tick();
    await start();
    await tick();
    expect(await summary()).toMatchObject({ engine: "rules", usedTokens: 0, counts: { unchanged: 2, done: 0 } });
  });

  it("refuses a second start, also when both arrive together", async () => {
    const { fixture, items } = await setup(3);
    const results = await Promise.all([startRun(fixture.jobId), startRun(fixture.jobId)]);
    expect(results.map((result) => (result.ok ? "ok" : result.reason)).sort()).toEqual(["active", "ok"]);
    expect(await items()).toHaveLength(3);
  });

  it("refuses without permission and in another workspace", async () => {
    const theirs = await setup(1);
    const { runId } = await theirs.start();
    const mine = await setup(1);
    expect(await estimateRun(theirs.fixture.jobId)).toEqual({ ok: false, reason: "forbidden" });
    expect(await startRun(theirs.fixture.jobId)).toEqual({ ok: false, reason: "forbidden" });
    expect(await listRuns(theirs.fixture.jobId)).toEqual({ ok: false, reason: "forbidden" });
    for (const change of [pauseRun, resumeRun, cancelRun, listRunProblems]) {
      expect(await change(runId)).toEqual({ ok: false, reason: "forbidden" });
    }
    state.forbidden = true;
    expect(await startRun(mine.fixture.jobId)).toEqual({ ok: false, reason: "forbidden" });
    expect(await theirs.items()).toMatchObject([{ status: "pending" }]);
  });

  it("evaluates each application once with two schedulers at work", async () => {
    const { start, summary, items } = await setup(8);
    await start();
    await Promise.all([tick(), tick()]);
    expect(fakeModel.prompts).toHaveLength(8);
    expect((await items()).map((row) => row.status)).toEqual(Array(8).fill("completed"));
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 8 } });
  });

  it("tells who started a run that it finished, once", async () => {
    const { fixture, userId, start } = await setup(2);
    await start();
    await Promise.all([tick(), tick()]);
    await tick();
    const told = await db
      .select({ userId: notifications.userId, metadata: notifications.metadata })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fixture.workspaceId), eq(notifications.type, "evaluation_run_finished")));
    expect(told.map((row) => row.userId)).toEqual([userId]);
    expect(told[0]!.metadata).toMatchObject({ copy: { key: "evaluationRunFinished", values: { count: 2, failed: 0 } } });
  });

  it("resumes what a dead worker left, and discards that worker's late result", async () => {
    const { fixture, start, summary, items } = await setup(1);
    const { runId } = await start();
    let late!: () => void;
    const answered = new Promise<void>((resolve) => (late = resolve));
    let asked!: () => void;
    const askedOnce = new Promise<void>((resolve) => (asked = resolve));
    state.onPrompt = async () => {
      state.onPrompt = null;
      asked();
      await answered;
    };
    const first = tick({ slots: 1 });
    await askedOnce;
    // Its lease expires while the model is still answering.
    await db
      .update(evaluationJobs)
      .set({ lockedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(evaluationJobs.runId, runId));
    // The queue of automatic evaluations leaves run jobs alone.
    expect((await claimedByQueue()).map((row) => row.runId)).not.toContain(runId);
    await tick({ slots: 1 });
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 1 } });
    late();
    expect(await first).toMatchObject({ claimed: 1, succeeded: 0 });
    expect((await items())[0]).toMatchObject({ status: "completed", attempts: 2 });
    const [run] = await db.select().from(evaluationRuns).where(eq(evaluationRuns.id, runId));
    expect([run!.done, run!.failed]).toEqual([1, 0]);
    expect(fixture.workspaceId).toBeTruthy();
  });

  it("gives up on an application that keeps killing the worker", async () => {
    const { start, summary } = await setup(1);
    const { runId } = await start();
    await db
      .update(evaluationJobs)
      .set({ status: "running", attempts: 3, lockedBy: "dead", lockedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(evaluationJobs.runId, runId));
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", counts: { failed: 1 } });
    expect(await listRunProblems(runId)).toMatchObject({ total: 1, items: [{ status: "failed", reason: "interrupted" }] });
    state.canSeeCandidates = false;
    expect(await listRunProblems(runId)).toMatchObject({ items: [{ name: null, candidateId: null }] });
  });

  it("pauses, resumes and cancels", async () => {
    const { start, summary, items } = await setup(3);
    const { runId } = await start();
    await tick({ maxItems: 1 });
    expect(await pauseRun(runId)).toEqual({ ok: true });
    expect(await tick()).toMatchObject({ claimed: 0 });
    expect(await summary()).toMatchObject({ status: "paused", pauseReason: "user", counts: { done: 1, waiting: 2 } });

    expect(await resumeRun(runId)).toEqual({ ok: true });
    await tick({ maxItems: 1 });
    expect(await cancelRun(runId)).toEqual({ ok: true });
    expect(await tick()).toMatchObject({ claimed: 0 });
    expect(await summary()).toMatchObject({
      status: "canceled",
      cancelReason: "canceled",
      counts: { done: 2, canceled: 1, waiting: 0 },
    });
    expect((await items()).filter((row) => row.status === "canceled")).toHaveLength(1);
    expect(await resumeRun(runId)).toEqual({ ok: false, reason: "not_found" });
  });

  it("stops at the monthly limit without failing anything, and resumes when there is room", async () => {
    const { fixture, start, summary } = await setup(4);
    const { runId } = await start();
    const [run] = await db.select().from(evaluationRuns).where(eq(evaluationRuns.id, runId));
    const each = Math.ceil(run!.estimatedTokens! / run!.total);
    await limit(fixture.workspaceId, { aiMonthlyTokenLimit: each });

    // Room for one: two schedulers together must not both take it.
    const ref = { id: runId, workspaceId: fixture.workspaceId };
    const claims = await Promise.all(["a", "b", "c", "d"].map((worker) => claimRunJob(ref, worker)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    await db
      .update(evaluationJobs)
      .set({ status: "pending", attempts: 0, lockedAt: null, lockedBy: null })
      .where(eq(evaluationJobs.runId, runId));

    await db.insert(aiUsageEvents).values({
      workspaceId: fixture.workspaceId,
      surface: "chat",
      provider: "openai",
      modelId: "other",
      promptTokens: each,
      completionTokens: 0,
    });
    expect(await tick()).toMatchObject({ claimed: 0, failed: 0 });
    expect(await summary()).toMatchObject({ status: "paused", pauseReason: "limit", counts: { waiting: 4, failed: 0 } });
    expect(await resumeRun(runId)).toEqual({ ok: false, reason: "limit" });
    expect(fakeModel.prompts).toHaveLength(0);

    await limit(fixture.workspaceId, { aiMonthlyTokenLimit: 10_000_000 });
    expect(await resumeRun(runId)).toEqual({ ok: true });
    await tick();
    const done = await summary();
    expect(done).toMatchObject({ status: "completed", counts: { done: 4 } });
    expect(done.usedTokens).toBeGreaterThan(0);
  });

  it("runs no more at once than the workspace allows", async () => {
    const { fixture, start } = await setup(3);
    const { runId } = await start();
    await limit(fixture.workspaceId, { aiConcurrency: 1 });
    const ref = { id: runId, workspaceId: fixture.workspaceId };
    const claims = await Promise.all(["a", "b", "c"].map((worker) => claimRunJob(ref, worker)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    let atOnce = 0;
    let most = 0;
    state.onPrompt = async () => {
      most = Math.max(most, ++atOnce);
      await new Promise((resolve) => setTimeout(resolve, 20));
      atOnce--;
    };
    await db
      .update(evaluationJobs)
      .set({ status: "pending", lockedAt: null, lockedBy: null })
      .where(eq(evaluationJobs.runId, runId));
    await tick();
    expect(most).toBe(1);
  });

  it("shares one workspace's limit between the runs of its jobs", async () => {
    const { fixture, start } = await setup(1);
    const other = await fixture.addJob();
    await fixture.addApplication({ stageId: other.stages.applied!.id, jobId: other.jobId });
    const first = await start();
    const second = await startRun(other.jobId);
    await limit(fixture.workspaceId, { aiConcurrency: 1 });
    for (let round = 0; round < 5; round++) {
      const claims = await Promise.all(
        [first.runId, (second as { runId: string }).runId].map((id) =>
          claimRunJob({ id, workspaceId: fixture.workspaceId }, `w-${id}`),
        ),
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      await db
        .update(evaluationJobs)
        .set({ status: "pending", attempts: 0, lockedAt: null, lockedBy: null })
        .where(eq(evaluationJobs.workspaceId, fixture.workspaceId));
    }
  });

  it("gives workspaces turns", async () => {
    const big = await setup(6);
    await big.start();
    const small = await setup(2);
    await small.start();
    await tick({ maxItems: 4, slots: 1 });
    expect((await big.items()).filter((row) => row.status === "completed")).toHaveLength(2);
    expect((await small.items()).filter((row) => row.status === "completed")).toHaveLength(2);
  });

  it("holds no database transaction while the model answers", async () => {
    const { start, summary } = await setup(3);
    await start();
    let open = 0;
    const seen: number[] = [];
    const transaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation(async (...args) => {
      open++;
      try {
        return await transaction(...args);
      } finally {
        open--;
      }
    });
    state.onPrompt = async () => {
      seen.push(open);
    };
    await tick({ slots: 1 });
    spy.mockRestore();
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((count) => count === 0)).toBe(true);
    expect(await summary()).toMatchObject({ status: "completed" });
  });

  it("stops rather than mix versions when criteria are published mid-run", async () => {
    const { fixture, rubricId, start, summary } = await setup(3);
    await start();
    await tick({ maxItems: 1 });
    await db.update(evaluationRubrics).set({ status: "archived" }).where(eq(evaluationRubrics.id, rubricId!));
    await fixture.publishRubric([{ key: "python", label: "Python 3" }], { version: 2 });
    await tick();
    expect(await summary()).toMatchObject({
      status: "canceled",
      cancelReason: "superseded",
      rubricVersion: 1,
      counts: { done: 1, canceled: 2 },
    });
    const scored = await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId));
    expect(scored.map((row) => row.rubricId)).toEqual([rubricId]);
  });

  it("runs on the job's implicit criteria when nothing is published", async () => {
    const { fixture, start, summary } = await setup(2, { criteria: false });
    fakeModel.respond = () => JSON.stringify({ score: 50, recommendation: "maybe", summary: "s", strengths: [], gaps: [], criteria: [] });
    await start();
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", rubricVersion: null, counts: { done: 2 } });
    expect(await estimateRun(fixture.jobId)).toMatchObject({ estimate: { rubricVersion: null } });
  });

  it("skips who was deleted, anonymized or closed after the start", async () => {
    const { people, start, summary } = await setup(4);
    const { runId } = await start();
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, people[0]!.candidateId));
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, people[1]!.candidateId));
    await db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, people[2]!.applicationId));
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 1, skipped: 3 } });
    const problems = await listRunProblems(runId);
    expect(problems).toMatchObject({ total: 3 });
    const items = (problems as { items: Array<{ reason: string; name: string | null }> }).items;
    expect(items.map((item) => item.reason).sort()).toEqual(["closed", "gone", "gone"]);
    expect(items.filter((item) => item.name === null)).toHaveLength(2);
    expect(fakeModel.prompts).toHaveLength(1);
  });

  it("evaluates a merged application for the surviving candidate", async () => {
    const { fixture, people, start, summary } = await setup(2);
    await start();
    const [merged, survivor] = people;
    // What a merge does to a queued job: the application and the job change owner.
    await db.delete(applications).where(eq(applications.id, survivor!.applicationId));
    await db.update(applications).set({ candidateId: survivor!.candidateId }).where(eq(applications.id, merged!.applicationId));
    await db.update(evaluationJobs).set({ candidateId: survivor!.candidateId }).where(eq(evaluationJobs.applicationId, merged!.applicationId));
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, merged!.candidateId));
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 1, removed: 1 } });
    const [evaluation] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId));
    expect(evaluation!.candidateId).toBe(survivor!.candidateId);
  });

  it("writes nothing for someone anonymized while the model was answering", async () => {
    const { fixture, people, start, summary } = await setup(1);
    await start();
    state.onPrompt = async () => {
      state.onPrompt = null;
      await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, people[0]!.candidateId));
    };
    await tick();
    expect(await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId))).toEqual([]);
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 0, skipped: 1 } });
  });

  it("counts someone erased after the start, and still finishes", async () => {
    const { people, start, summary } = await setup(2);
    await start();
    await db.delete(evaluationJobs).where(eq(evaluationJobs.candidateId, people[0]!.candidateId));
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", total: 2, counts: { done: 1, removed: 1 } });
  });

  it("stops when the person it runs as loses the permission", async () => {
    const { fixture, userId, start, summary } = await setup(3);
    const { runId } = await start();
    await tick({ maxItems: 1 });
    await db.update(member).set({ role: "interviewer" }).where(eq(member.userId, userId));
    await tick();
    expect(await summary()).toMatchObject({ status: "paused", pauseReason: "forbidden", counts: { done: 1, waiting: 2 } });
    expect(fakeModel.prompts).toHaveLength(1);

    state.userId = await addMember(fixture.workspaceId, "owner", "second");
    expect(await resumeRun(runId)).toEqual({ ok: true });
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 3 } });
  });

  it("pauses when the provider is removed, and after repeated failures", { timeout: 30_000 }, async () => {
    const removed = await setup(2);
    await removed.start();
    state.ai = false;
    await tick();
    expect(await removed.summary()).toMatchObject({ status: "paused", pauseReason: "ai_unavailable", counts: { waiting: 2 } });

    await cancelEarlierRuns();
    state.ai = true;
    const failing = await setup(9);
    await failing.start();
    fakeModel.respond = () => "not json";
    await tick({ slots: 1 });
    expect(await failing.summary()).toMatchObject({
      status: "paused",
      pauseReason: "ai_failing",
      fellBack: 5,
      counts: { waiting: 4 },
    });
  });

  it("keeps a person's review and leaves it to be checked again", async () => {
    const { fixture, userId, people, start } = await setup(1);
    await start();
    await tick();
    const [evaluation] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId));
    await db.insert(evaluationReviews).values({
      workspaceId: fixture.workspaceId,
      applicationId: people[0]!.applicationId,
      evaluationId: evaluation!.id,
      criterionKey: "python",
      action: "override",
      fromStatus: "met",
      toStatus: "partial",
      note: "Only scripts.",
      reviewerId: userId,
      rubricId: evaluation!.rubricId,
    });
    await db.update(evaluationRubrics).set({ status: "archived" }).where(eq(evaluationRubrics.id, evaluation!.rubricId!));
    const second = await fixture.publishRubric([{ key: "python", label: "Python" }], { version: 2 });
    await start();
    await tick();
    const [after] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.workspaceId, fixture.workspaceId));
    expect(after!.rubricId).toBe(second);
    expect(after!.reviewedAt).not.toBeNull();
    const reviews = await db.select().from(evaluationReviews).where(eq(evaluationReviews.workspaceId, fixture.workspaceId));
    expect(reviews.map((review) => review.rubricId)).toEqual([evaluation!.rubricId]);
    const [application] = await db.select().from(applications).where(eq(applications.id, people[0]!.applicationId));
    expect(application).toMatchObject({ status: "active", currentStageId: fixture.stages.applied!.id });
  });

  it("rates only what has no current score, and sees a new version (B6, B7)", async () => {
    state.ai = false;
    const { fixture, rubricId, items } = await setup(32);
    const bulk = () => bulkGenerateAiEvaluationsForJobAction({ jobId: fixture.jobId });
    // Past the 30 per 10 minutes of the single action.
    expect(await bulk()).toMatchObject({ success: true, queued: 32 });
    await tick();
    expect((await items()).filter((row) => row.status === "completed")).toHaveLength(32);
    expect(await bulk()).toEqual({ success: true, queued: 0, runId: null });

    await db.update(evaluationRubrics).set({ status: "archived" }).where(eq(evaluationRubrics.id, rubricId!));
    await fixture.publishRubric([{ key: "python", label: "Python" }], { version: 2 });
    expect(await bulk()).toMatchObject({ queued: 32 });
    expect(await bulk()).toEqual({ success: false, error: "runAlreadyActive" });
  }, 60_000);

  it("runs with automatic evaluation off (B8)", async () => {
    state.ai = false;
    const { fixture, start, summary } = await setup(1);
    await limit(fixture.workspaceId, { aiAutoScore: false });
    await start();
    await tick();
    expect(await summary()).toMatchObject({ status: "completed", counts: { done: 1 } });
  });

  it("goes away with its job", async () => {
    const { fixture, start, items } = await setup(1);
    await start();
    await db.delete(jobs).where(eq(jobs.id, fixture.jobId));
    expect(await items()).toEqual([]);
    expect(await tick()).toMatchObject({ claimed: 0 });
  });
});
