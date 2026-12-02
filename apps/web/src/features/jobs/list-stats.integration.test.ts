import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, jobHiringTeam, jobStages, user } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Stats", slug: "stats" },
    user: { id: ctx.userId, email: "stats@example.test", name: "Stats User", image: null },
    membership: { id: "member", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { listJobsWithStats } from "./data";

describe.skipIf(!runPipelineIntegration)("job list stats (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("counts active applications in an offer stage and lists the job's recruiters", async () => {
    const offer = fx.stages.offer!;
    const applied = fx.stages.applied!;
    await fx.addApplication({ stageId: offer.id });
    await fx.addApplication({ stageId: offer.id });
    await fx.addApplication({ stageId: applied.id });
    // A rejected application sitting in the offer stage is no longer "in offer".
    await fx.addApplication({ stageId: offer.id, status: "rejected" });
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: fx.userId,
      role: "recruiter",
    });

    const [row] = (await listJobsWithStats()).filter((job) => job.id === fx.jobId);
    expect(row).toMatchObject({ applicants: 4, activeApplicants: 3, offerApplicants: 2 });
    const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, fx.userId));
    expect(row.recruiters).toEqual([{ userId: fx.userId, name: owner.name, image: null }]);
  });

  it("follows the stored stage kind, not the stage name", async () => {
    const offer = fx.stages.offer!;
    await db.update(jobStages).set({ name: "Final conversation" }).where(eq(jobStages.id, offer.id));
    const [row] = (await listJobsWithStats()).filter((job) => job.id === fx.jobId);
    expect(row.offerApplicants).toBe(2);
  });

  it("reports zero offers and no recruiters for a job without either", async () => {
    const other = await fx.addJob();
    const [row] = (await listJobsWithStats()).filter((job) => job.id === other.jobId);
    expect(row).toMatchObject({ offerApplicants: 0, recruiters: [] });
  });
});
