import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { applicationStageHistory, applications, db, jobHiringTeam, jobStages } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
    user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { getNoMovement } from "@/features/dashboard/no-movement";
import { listCandidateDirectory } from "@/features/candidates/data";
import { getDirectoryNeighbours } from "@/features/candidates/queue-neighbors";
import { getPipelineData, getPipelineSummary } from "@/features/pipeline/data";
import { assignApplicationOwners } from "@/features/applications/ownership";
import { resolveSearchActor } from "@/features/search/workspace-search";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("stage SLA and no-movement views (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let teammate: string;
  const users: string[] = [];
  let staleDefault: { applicationId: string; candidateId: string };
  let staleCustom: { applicationId: string; candidateId: string };
  let fresh: { applicationId: string; candidateId: string };
  let hiredOld: { applicationId: string; candidateId: string };
  let unownedStale: { applicationId: string; candidateId: string };

  async function enteredDaysAgo(applicationId: string, days: number) {
    const at = new Date(Date.now() - days * DAY);
    await db.update(applicationStageHistory).set({ createdAt: at }).where(eq(applicationStageHistory.applicationId, applicationId));
    await db.update(applications).set({ createdAt: at }).where(eq(applications.id, applicationId));
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "admin");
    teammate = await addMember(fx.workspaceId, "admin", "teammate");
    users.push(admin, teammate);
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = admin;
    ctx.roleKey = "admin";

    // Screening has a 3 day SLA, Applied keeps the default (14 days).
    await db.update(jobStages).set({ slaDays: 3 }).where(eq(jobStages.id, fx.stages.screening!.id));

    staleDefault = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await enteredDaysAgo(staleDefault.applicationId, 15);
    staleCustom = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await enteredDaysAgo(staleCustom.applicationId, 4);
    fresh = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await enteredDaysAgo(fresh.applicationId, 1);
    hiredOld = await fx.addApplication({ stageId: fx.stages.hired!.id, status: "hired" });
    await enteredDaysAgo(hiredOld.applicationId, 90);
    unownedStale = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await enteredDaysAgo(unownedStale.applicationId, 20);

    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: admin,
      applicationIds: [staleDefault.applicationId, staleCustom.applicationId, fresh.applicationId, hiredOld.applicationId],
      ownerId: teammate,
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("uses the stage SLA when set and the default otherwise; finished applications never count", async () => {
    ctx.userId = teammate;
    const result = await getNoMovement(await resolveSearchActor());
    const ids = result.items.map((item) => item.applicationId);
    expect(ids).toContain(staleDefault.applicationId);
    expect(ids).toContain(staleCustom.applicationId);
    expect(ids).not.toContain(fresh.applicationId);
    expect(ids).not.toContain(hiredOld.applicationId);
    // Not owned by the teammate and nobody's team yet.
    expect(ids).not.toContain(unownedStale.applicationId);
    expect(result.total).toBe(2);
    const custom = result.items.find((item) => item.applicationId === staleCustom.applicationId);
    expect(custom).toMatchObject({ slaDays: 3 });
    expect(result.items.find((item) => item.applicationId === staleDefault.applicationId)?.slaDays).toBe(14);
  });

  it("counts an unowned application for the job's hiring team", async () => {
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: teammate, role: "hiring_manager" });
    ctx.userId = teammate;
    const result = await getNoMovement(await resolveSearchActor());
    expect(result.items.map((item) => item.applicationId)).toContain(unownedStale.applicationId);
    // Longest past its SLA first: the 20 day old default-SLA one is 6 days over, the custom one 1.
    expect(result.items[0]?.applicationId).toBe(unownedStale.applicationId);
    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.userId, teammate));
  });

  it("filters the directory by 'My candidates' and 'No movement', and the pager follows", async () => {
    ctx.userId = teammate;
    const mine = await listCandidateDirectory({ mine: true });
    expect(mine.rows.map((row) => row.id).sort()).toEqual(
      [staleDefault, staleCustom, fresh, hiredOld].map((entry) => entry.candidateId).sort(),
    );
    const stalled = await listCandidateDirectory({ overSla: true });
    expect(stalled.rows.map((row) => row.id).sort()).toEqual(
      [staleDefault, staleCustom, unownedStale].map((entry) => entry.candidateId).sort(),
    );
    expect(stalled.rows.every((row) => row.latestApplication?.overSla)).toBe(true);
    const both = await listCandidateDirectory({ mine: true, overSla: true });
    expect(both.rows.map((row) => row.id).sort()).toEqual(
      [staleDefault, staleCustom].map((entry) => entry.candidateId).sort(),
    );
    expect(both.rows[0]?.latestApplication?.ownerId).toBe(teammate);

    const neighbours = await getDirectoryNeighbours(
      await resolveSearchActor(),
      { mine: "1", stalled: "1" },
      staleDefault.candidateId,
    );
    expect(neighbours.total).toBe(2);
  });

  it("another member's 'My candidates' is empty of the teammate's applications", async () => {
    ctx.userId = admin;
    const mine = await listCandidateDirectory({ mine: true });
    expect(mine.rows).toHaveLength(0);
  });

  it("reports the per-stage SLA on the board and counts over-SLA applications in the summary", async () => {
    ctx.userId = admin;
    const data = await getPipelineData(fx.jobId);
    if (data.kind !== "ready") throw new Error("expected a pipeline");
    expect(data.stages.find((stage) => stage.id === fx.stages.screening!.id)?.slaDays).toBe(3);
    expect(data.stages.find((stage) => stage.id === fx.stages.applied!.id)?.slaDays).toBeNull();
    expect(data.applications.find((a) => a.id === staleCustom.applicationId)).toMatchObject({ slaDays: 3, ownerId: teammate });
    expect(data.applications.find((a) => a.id === staleDefault.applicationId)?.slaDays).toBe(14);
    const summary = await getPipelineSummary(fx.jobId);
    expect(summary?.stalledCandidates).toBe(3);
  });

  it("rejects an SLA outside 1 to 365 days at the database", async () => {
    await expect(
      db.update(jobStages).set({ slaDays: 0 }).where(eq(jobStages.id, fx.stages.applied!.id)),
    ).rejects.toThrow();
    void randomUUID;
  });
});
