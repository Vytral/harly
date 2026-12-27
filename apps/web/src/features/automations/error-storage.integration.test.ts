import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  member,
  workflowActionEffects,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
  workflowRunSteps,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));

import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { runWorkflow } from "./engine";
import { getAutomationTool } from "./registry";
import { runWorkflowV2 } from "./runtime/worker";

const ADDRESS = "canary.person@example.test";
const VALUE = "CanaryParameterValue";
const RAW = `Failed query: insert into "candidates" values ($1) for ${ADDRESS}\nparams: ${VALUE},${ADDRESS}`;

describe.skipIf(!runPipelineIntegration)("what a failed step stores (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db
      .insert(member)
      .values({ id: `member-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
    vi.spyOn(getAutomationTool("add_tag", 1)!, "run").mockImplementation(async () => ({
      success: false,
      error: RAW,
      errorCode: "PROVIDER_FAILURE",
    }));
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await fx?.cleanup();
  });

  it.each([1, 2] as const)("keeps no query values or addresses (engine v%i)", async (engine) => {
    const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const payload = { application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId } };
    const event = "application.created" as const;
    const recipe = {
      trigger: { event },
      conditions: [],
      actions: [{ type: "add_tag" as const, config: { label: "x" }, continueOnError: false }],
    };
    const graph: WorkflowGraphV2 = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event },
        { id: "step", type: "action", actionType: "add_tag", toolVersion: 1, failurePolicy: "stop", input: { label: { kind: "literal", value: "x" } } },
        { id: "done", type: "end", result: "completed" },
      ],
      edges: [
        { id: "a", source: "trigger", port: "next", target: "step" },
        { id: "b", source: "step", port: "success", target: "done" },
      ],
    };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({ workspaceId: fx.workspaceId, name: "Canary", triggerEvent: event, createdById: fx.userId, engineVersion: engine, ...recipe })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        name: "Canary",
        version: 1,
        schemaVersion: 2,
        graph,
        contentHash: semanticGraphHash(graph),
        publishedAt: new Date(),
        createdById: fx.userId,
        triggerEvent: event,
        ...recipe,
      })
      .returning();
    const [run] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        triggerEvent: event,
        triggerPayload: payload,
        nextAttemptAt: new Date(Date.now() - 60_000),
        ...(engine === 2
          ? { engineVersion: 2, versionId: version!.id, logicalStatus: "queued", cursorNodeId: "trigger", contextSnapshot: payload }
          : { definitionSnapshot: { ...recipe, createdById: fx.userId } }),
      })
      .returning();
    await (engine === 2 ? runWorkflowV2(run!.id) : runWorkflow(run!.id));

    const where = (table: typeof workflowRunSteps | typeof workflowActionEffects) =>
      and(eq(table.workspaceId, fx.workspaceId), eq(table.runId, run!.id));
    const executions = await db.select().from(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, run!.id));
    const stored = JSON.stringify([
      await db.select({ error: workflowRuns.error }).from(workflowRuns).where(eq(workflowRuns.id, run!.id)),
      executions,
      await db.select().from(workflowNodeAttempts).where(eq(workflowNodeAttempts.workspaceId, fx.workspaceId)),
      await db.select().from(workflowRunSteps).where(where(workflowRunSteps)),
      await db.select().from(workflowActionEffects).where(where(workflowActionEffects)),
    ]);
    // The message is kept, without what it quoted.
    expect(stored).toContain("Failed query");
    expect(stored).not.toContain(VALUE);
    expect(stored).not.toContain(ADDRESS);
    expect(stored).toContain("PROVIDER_FAILURE");
  });
});
