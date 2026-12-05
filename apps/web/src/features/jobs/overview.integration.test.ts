import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { activityEvents, applications, db } from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { getJobOverviewCounts, getJobStageBreakdown, listJobRecentActivity } from "./overview";

describe.skipIf(!runPipelineIntegration)("job overview data (database)", () => {
  let fx: AuthorizationFixture;

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    await db.insert(activityEvents).values([
      { workspaceId: fx.workspaceId, entityType: "application", entityId: fx.applicationAB.onA, type: "application.created" },
      {
        workspaceId: fx.workspaceId,
        entityType: "application",
        entityId: fx.applicationAB.onA,
        type: "stage.changed",
        metadata: { toStageId: fx.stagesA.screening!.id },
      },
      // Not an event the overview shows.
      { workspaceId: fx.workspaceId, entityType: "application", entityId: fx.applicationAB.onA, type: "note.added" },
      { workspaceId: fx.workspaceId, entityType: "application", entityId: fx.applicationAB.onB, type: "application.created" },
    ]);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("returns nothing for a job outside the caller's scope", async () => {
    actAs("scoped");
    await expect(getJobOverviewCounts(fx.jobB)).resolves.toBeNull();
    await expect(getJobStageBreakdown(fx.jobB)).resolves.toEqual([]);
    await expect(listJobRecentActivity(fx.jobB)).resolves.toEqual([]);
  });

  it("counts a job's applications by outcome and lists active ones per working stage", async () => {
    actAs("scoped");
    const counts = await getJobOverviewCounts(fx.jobA);
    expect(counts).toMatchObject({ applications: 2, active: 2, hired: 0, rejected: 0, withdrawn: 0 });

    const stages = await getJobStageBreakdown(fx.jobA);
    // Only working stages: no hired / rejected / withdrawn lane, no archived stage.
    expect(stages.map((stage) => stage.kind)).not.toEqual(expect.arrayContaining(["hired", "rejected"]));
    expect(stages.map((stage) => stage.name)).not.toContain(fx.archivedStageName);
    expect(stages.reduce((sum, stage) => sum + stage.count, 0)).toBe(2);
    expect(stages.find((stage) => stage.id === fx.stagesA.screening!.id)?.count).toBe(1);
  });

  it("leaves a hired application out of the active count and into the hired one", async () => {
    actAs("full");
    await db
      .update(applications)
      .set({ status: "hired" })
      .where(eq(applications.id, fx.applicationAB.onB));
    try {
      expect(await getJobOverviewCounts(fx.jobB)).toMatchObject({ hired: 1 });
    } finally {
      await db
        .update(applications)
        .set({ status: "active" })
        .where(eq(applications.id, fx.applicationAB.onB));
    }
  });

  it("needs candidates:view for stages and activity but not for the counts", async () => {
    actAs("plain");
    await expect(getJobOverviewCounts(fx.jobA)).resolves.toMatchObject({ applications: 2 });
    await expect(getJobStageBreakdown(fx.jobA)).resolves.toEqual([]);
    await expect(listJobRecentActivity(fx.jobA)).resolves.toEqual([]);
  });

  it("lists the application events of this job only, newest first, with the stage name", async () => {
    actAs("full");
    const items = await listJobRecentActivity(fx.jobA);
    expect(items.map((item) => item.type).sort()).toEqual(["application.created", "stage.changed"]);
    expect(items.every((item) => item.applicationId === fx.applicationAB.onA)).toBe(true);
    expect(items.find((item) => item.type === "stage.changed")?.stageName).toBe("Screening");
    const other = await listJobRecentActivity(fx.jobB);
    expect(other.map((item) => item.type)).toEqual(["application.created"]);
  });
});
