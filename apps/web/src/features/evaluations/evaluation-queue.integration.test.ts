/**
 * The queue of automatic evaluations, unchanged by re-evaluation runs: one row
 * per application, and nothing with auto-score off (B8). B6 and B7, and runs
 * getting past both, are covered in runs.integration.test.ts.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: async () => null }));
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { eq } from "drizzle-orm";
import { db, evaluationJobs, organization, workspaceSettings } from "@harly/db";

import { scheduleAutoScore } from "@/features/applications/auto-score";
import { enqueueCandidateEvaluationJob } from "@/features/evaluations/service";
import { claimedByQueue, createEvaluationFixture, storedState } from "@/test-support/evaluation-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

integration("the automatic evaluation queue", () => {
  const workspaces: string[] = [];
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
  });

  async function setup() {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    Object.assign(state, { workspaceId: fixture.workspaceId, userId: fixture.userId });
    return { fixture };
  }

  it("the queue keeps one row per application and does nothing with auto-score off", async () => {
    const { fixture } = await setup();
    const { applicationId, candidateId } = await fixture.addCandidate();
    const job = { workspaceId: fixture.workspaceId, applicationId, candidateId, jobId: fixture.jobId };
    const queued = await enqueueCandidateEvaluationJob(job);
    await scheduleAutoScore(applicationId, fixture.workspaceId);

    expect(await enqueueCandidateEvaluationJob(job)).toEqual(queued);
    const claimed = await claimedByQueue();
    expect(claimed.map((row) => row.id)).not.toContain(queued.id);

    await db.update(workspaceSettings).set({ aiAutoScore: false }).where(eq(workspaceSettings.organizationId, fixture.workspaceId));
    const other = await fixture.addCandidate();
    const second = await enqueueCandidateEvaluationJob({ ...job, ...other });
    await scheduleAutoScore(other.applicationId, fixture.workspaceId, { jobId: second.id, workerId: "w" });
    expect((await storedState(fixture.workspaceId, other.applicationId)).row).toBeUndefined();
    expect(await db.select().from(evaluationJobs).where(eq(evaluationJobs.workspaceId, fixture.workspaceId))).toHaveLength(2);
  });
});
