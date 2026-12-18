import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, jobs } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const actor = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/features/search/workspace-search", () => ({
  resolveSearchActor: async () => actor.current,
}));

import { listJobsPage } from "./queries";

describe.skipIf(!runPipelineIntegration)("MCP public job count (database)", () => {
  let fx: PipelineFixture;
  let futureId: string;
  let expiredId: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    actor.current = {
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      permissions: ["jobs:view"],
      scope: { jobAccess: "all", departments: [], regions: [] },
    };
    futureId = (await fx.addJob()).jobId;
    expiredId = (await fx.addJob()).jobId;
    await db.update(jobs).set({ publishedAt: new Date(Date.now() + 86_400_000) }).where(eq(jobs.id, futureId));
    await db.update(jobs).set({ validThrough: new Date(Date.now() - 86_400_000) }).where(eq(jobs.id, expiredId));
  });

  afterAll(async () => {
    await fx?.cleanup();
    actor.current = null;
  });

  it("counts only currently visible public open jobs, excluding scheduled and expired jobs", async () => {
    const result = await listJobsPage({ status: "open", publicOnly: true, limit: 1, offset: 0 });
    expect(result.total).toBe(1);
    expect(result.rows).toHaveLength(1);
  });
});
