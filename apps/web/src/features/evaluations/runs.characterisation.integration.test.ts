/** Re-evaluation as 0.6.4 does it: defects B6, B7 and B8. */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ workspaceId: "", userId: "", limited: [] as string[] }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/server/api/ratelimit", () => ({
  enforceRateLimit: async (key: string) => {
    state.limited.push(key);
    // The single action's allowance.
    if (key.startsWith("ai-score:") && state.limited.filter((k) => k === key).length > 30) throw new Error("limited");
  },
}));
vi.mock("@/features/workspaces/permissions-server", () => {
  const context = async () => ({
    organization: { id: state.workspaceId },
    user: { id: state.userId, email: "actor@example.test" },
  });
  return {
    requireApplicationPermission: context,
    requireJobPermission: context,
    requireCandidatePermission: context,
    getRolePolicy: vi.fn(),
  };
});
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: async () => null }));
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { eq } from "drizzle-orm";
import { db, evaluationJobs, evaluationRubrics, organization, workspaceSettings } from "@harly/db";

import { scheduleAutoScore } from "@/features/applications/auto-score";
import { bulkGenerateAiEvaluationsForJobAction } from "@/features/candidates/ai-actions";
import { claimDueEvaluationJobs, enqueueCandidateEvaluationJob } from "@/features/evaluations/service";
import { createEvaluationFixture, storedState } from "@/test-support/evaluation-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

integration("re-evaluation before runs", () => {
  const workspaces: string[] = [];
  beforeEach(() => {
    state.limited = [];
  });
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function setup() {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    Object.assign(state, { workspaceId: fixture.workspaceId, userId: fixture.userId });
    const bulk = () => bulkGenerateAiEvaluationsForJobAction({ jobId: fixture.jobId });
    return { fixture, bulk };
  }

  it("B6: does not see that a new criteria version made the scores old", async () => {
    const { fixture, bulk } = await setup();
    const first = await fixture.publishRubric([{ key: "python", label: "Python" }]);
    const { applicationId } = await fixture.addCandidate();
    expect(await bulk()).toMatchObject({ succeeded: 1 });

    await db.update(evaluationRubrics).set({ status: "archived" }).where(eq(evaluationRubrics.id, first));
    await fixture.publishRubric([{ key: "kubernetes", label: "Kubernetes" }], { version: 2 });

    expect(await bulk()).toMatchObject({ succeeded: 0, remaining: 0 });
    expect((await storedState(fixture.workspaceId, applicationId)).row!.rubricId).toBe(first);
  });

  it("B7: bulk scoring is stopped by the single action's 30 per 10 minutes", async () => {
    const { fixture, bulk } = await setup();
    for (let i = 0; i < 32; i++) await fixture.addCandidate();
    expect(await bulk()).toMatchObject({ succeeded: 25, failed: 0, remaining: 7 });
    expect(await bulk()).toMatchObject({ succeeded: 5, failed: 2 });
  }, 60_000);

  it("B8: the queue keeps one row per application and does nothing with auto-score off", async () => {
    const { fixture } = await setup();
    const { applicationId, candidateId } = await fixture.addCandidate();
    const job = { workspaceId: fixture.workspaceId, applicationId, candidateId, jobId: fixture.jobId };
    const queued = await enqueueCandidateEvaluationJob(job);
    await scheduleAutoScore(applicationId, fixture.workspaceId);

    expect(await enqueueCandidateEvaluationJob(job)).toEqual(queued);
    const claimed = await claimDueEvaluationJobs({ workerId: "w", limit: 500 });
    expect(claimed.map((row) => row.id)).not.toContain(queued.id);

    await db.update(workspaceSettings).set({ aiAutoScore: false }).where(eq(workspaceSettings.organizationId, fixture.workspaceId));
    const other = await fixture.addCandidate();
    const second = await enqueueCandidateEvaluationJob({ ...job, ...other });
    await scheduleAutoScore(other.applicationId, fixture.workspaceId, { jobId: second.id, workerId: "w" });
    expect((await storedState(fixture.workspaceId, other.applicationId)).row).toBeUndefined();
    expect(await db.select().from(evaluationJobs).where(eq(evaluationJobs.workspaceId, fixture.workspaceId))).toHaveLength(2);
  });
});
