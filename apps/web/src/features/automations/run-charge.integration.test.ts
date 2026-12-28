import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRunBuckets,
  workflowRuns,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));

// The database is shared: this suite's scheduler must not take other suites' runs.
const mine = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("./runtime/due-runs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runtime/due-runs")>();
  return {
    findDueWorkflowRuns: async () =>
      (await actual.findDueWorkflowRuns(undefined, 1_000)).filter((run) => run.workspaceId === mine.workspaceId),
  };
});

import { createTriggeredRun, type RunnableWorkflow } from "./create-run";
import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { dispatchDueWorkflowRuns } from "./dispatch";

const graph: WorkflowGraphV2 = {
  schemaVersion: 2,
  entryNodeId: "trigger",
  nodes: [
    { id: "trigger", type: "trigger", event: "application.created" },
    { id: "done", type: "end", result: "completed" },
  ],
  edges: [{ id: "e", source: "trigger", port: "next", target: "done" }],
};

describe.skipIf(!runPipelineIntegration)("the per-minute charge of a triggered run (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    mine.workspaceId = fx.workspaceId;
    await db
      .insert(member)
      .values({ id: `member-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function workflow(maxRunsPerMinute: number) {
    const recipe = { trigger: { event: "application.created" as const }, conditions: [], actions: [] };
    const [definition] = await db
      .insert(workflowDefinitions)
      .values({ workspaceId: fx.workspaceId, name: "Charge", triggerEvent: "application.created", createdById: fx.userId, engineVersion: 2, maxRunsPerMinute, ...recipe })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: definition!.id,
        name: "Charge",
        version: 1,
        schemaVersion: 2,
        graph,
        contentHash: semanticGraphHash(graph),
        publishedAt: new Date(),
        createdById: fx.userId,
        triggerEvent: "application.created",
        ...recipe,
      })
      .returning();
    const create = (sourceEventId: string) =>
      createTriggeredRun(db, {
        workspaceId: fx.workspaceId,
        workflow: { ...definition!, definitionVersion: 1, reentryPolicy: null } as unknown as RunnableWorkflow,
        version: { id: version!.id, entryNodeId: "trigger" },
        triggerEvent: "application.created",
        payload: {},
        context: {},
        sourceEventId,
        applicationId: null,
        candidateId: null,
        admit: true,
      });
    const charged = async () =>
      (await db.select().from(workflowRunBuckets).where(eq(workflowRunBuckets.workflowId, definition!.id))).reduce(
        (total, row) => total + row.reserved,
        0,
      );
    return { create, charged };
  }

  const statusOf = async (runId: string) =>
    (await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)))[0]!.logicalStatus;

  it("is not charged again when the scheduler picks up a run that never started", async () => {
    const { create, charged } = await workflow(100);
    const created = await create("one");
    if (created.kind !== "created") throw new Error("not created");
    expect(await charged()).toBe(1);
    // Due by this process's clock too, which may trail the database's.
    await db.update(workflowRuns).set({ nextAttemptAt: new Date(Date.now() - 1_000) }).where(eq(workflowRuns.id, created.runId));
    await dispatchDueWorkflowRuns();
    expect(await statusOf(created.runId)).toBe("succeeded");
    expect(await charged()).toBe(1);
  });

  it("is charged by the scheduler when the limit deferred it", async () => {
    const { create, charged } = await workflow(1);
    await create("first");
    const second = await create("second");
    if (second.kind !== "created" || !second.deferUntil) throw new Error("not deferred");
    expect(await charged()).toBe(1);
    // As if its minute had come.
    await db.update(workflowRuns).set({ nextAttemptAt: new Date(Date.now() - 1_000) }).where(eq(workflowRuns.id, second.runId));
    await db.delete(workflowRunBuckets).where(eq(workflowRunBuckets.workspaceId, fx.workspaceId));
    await dispatchDueWorkflowRuns();
    expect(await statusOf(second.runId)).toBe("succeeded");
    expect(await charged()).toBeGreaterThanOrEqual(1);
  });
});
