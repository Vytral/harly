import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { aiEvaluations, db, evaluationJobs, workspaceSettings } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const loadResume = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resume/load-resume-text", () => ({ loadResumeDocument: loadResume }));

import { scheduleAutoScore } from "@/features/applications/auto-score";
import { claimDueEvaluationJobs, enqueueCandidateEvaluationJob } from "./service";

const MINUTE = 60_000;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE);

describe.skipIf(!runPipelineIntegration)("interrupted evaluations (database)", () => {
  let fx: PipelineFixture;

  async function addJob(values: Partial<typeof evaluationJobs.$inferInsert> = {}) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const { id } = await enqueueCandidateEvaluationJob({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId,
      jobId: fx.jobId,
    });
    await db.update(evaluationJobs).set({ updatedAt: new Date(), ...values }).where(eq(evaluationJobs.id, id));
    return { id, applicationId };
  }

  const readJob = async (id: string) =>
    (await db.select().from(evaluationJobs).where(eq(evaluationJobs.id, id)))[0]!;
  const evaluationsOf = (applicationId: string) =>
    db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, applicationId));
  const claim = async (workerId: string) =>
    (await claimDueEvaluationJobs({ workerId, limit: 500 })).map((row) => row.id);

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiAutoScore: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiAutoScore: true } });
  });

  beforeEach(() => {
    loadResume.mockReset().mockResolvedValue({ text: null, document: null });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("reclaims a running job only once its lock is older than the TTL", async () => {
    const dead = await addJob({ status: "running", lockedBy: "dead", lockedAt: minutesAgo(11), attempts: 1 });
    const alive = await addJob({ status: "running", lockedBy: "alive", lockedAt: minutesAgo(9), attempts: 1 });

    const claimed = await claim("rescuer");
    expect(claimed).toContain(dead.id);
    expect(claimed).not.toContain(alive.id);
    expect(await readJob(dead.id)).toMatchObject({ status: "running", lockedBy: "rescuer", attempts: 2 });
    expect(await readJob(alive.id)).toMatchObject({ lockedBy: "alive", attempts: 1 });
    // Freshly locked again: a second worker does not get it.
    expect(await claim("other")).not.toContain(dead.id);
  });

  it("dead-letters an interrupted job that used all its attempts", async () => {
    const { id } = await addJob({ status: "running", lockedBy: "dead", lockedAt: minutesAgo(60), attempts: 8 });
    expect(await claim("rescuer")).not.toContain(id);
    expect(await readJob(id)).toMatchObject({ status: "dead_letter", attempts: 8, lockedBy: null });
  });

  it("completes a reclaimed evaluation", async () => {
    const { id, applicationId } = await addJob({ status: "running", lockedBy: "dead", lockedAt: minutesAgo(11), attempts: 1 });
    const workerId = `worker:${randomUUID()}`;
    expect(await claim(workerId)).toContain(id);
    await scheduleAutoScore(applicationId, fx.workspaceId, { jobId: id, workerId });
    expect(await evaluationsOf(applicationId)).toHaveLength(1);
    expect(await readJob(id)).toMatchObject({ status: "completed", lockedBy: null });
  });

  it("locks the inline path, and discards a stale worker's result and state", async () => {
    const { id, applicationId } = await addJob();
    loadResume.mockImplementationOnce(async () => {
      const running = await readJob(id);
      expect(running).toMatchObject({ status: "running", attempts: 1 });
      expect(running.lockedAt).toBeInstanceOf(Date);
      // It stalls past the TTL and another worker takes the job.
      await db.update(evaluationJobs).set({ lockedAt: minutesAgo(11) }).where(eq(evaluationJobs.id, id));
      expect(await claim("new-owner")).toContain(id);
      return { text: null, document: null };
    });
    await scheduleAutoScore(applicationId, fx.workspaceId);
    expect(loadResume).toHaveBeenCalledOnce();
    expect(await evaluationsOf(applicationId)).toEqual([]);
    expect(await readJob(id)).toMatchObject({ status: "running", lockedBy: "new-owner", attempts: 2 });
  });

  it("does not let a stale worker's failure touch the new owner's job", async () => {
    const { id, applicationId } = await addJob();
    loadResume.mockImplementationOnce(async () => {
      await db.update(evaluationJobs).set({ lockedAt: minutesAgo(11) }).where(eq(evaluationJobs.id, id));
      await claim("new-owner");
      throw new Error("resume unavailable");
    });
    await scheduleAutoScore(applicationId, fx.workspaceId);
    expect(await readJob(id)).toMatchObject({ status: "running", lockedBy: "new-owner", lastError: null });
  });

  it("does not start inline while a live worker has the job", async () => {
    const { id, applicationId } = await addJob({ status: "running", lockedBy: "alive", lockedAt: minutesAgo(1), attempts: 1 });
    await scheduleAutoScore(applicationId, fx.workspaceId);
    expect(loadResume).not.toHaveBeenCalled();
    expect(await readJob(id)).toMatchObject({ lockedBy: "alive", attempts: 1 });
  });
});
