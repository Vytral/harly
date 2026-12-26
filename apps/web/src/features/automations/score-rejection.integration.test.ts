import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  candidateDeletionJobs,
  db,
  jobStages,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
  workspaceSettings,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2, WorkflowNode } from "./definition/schema-v2";
import { runWorkflow } from "./engine";
import { validateGraphForPublish } from "./publish-validation";
import { getAutomationTool } from "./registry";
import { resolveWorkflowApproval, runWorkflowV2 } from "./runtime/worker";
import type { Action, Conditions, WorkflowEvent } from "./schema";
import { rejectingMoveNodeIds } from "./score-rejection-guard";

const LOW_SCORE: Conditions = [{ type: "leaf", field: { kind: "ai", path: "score" }, op: "lt", value: 50 }];
const NOT_SCORE: Conditions = [{ type: "leaf", field: { kind: "application", path: "source" }, op: "is_empty", value: null }];

const REJECT: Action = { type: "set_status", config: { status: "rejected" }, continueOnError: false };
const TAG: Action = { type: "add_tag", config: { label: "low" }, continueOnError: false };

function actionNode(id: string, action: Action): WorkflowNode {
  return {
    id,
    type: "action",
    actionType: action.type,
    toolVersion: 1,
    failurePolicy: action.continueOnError ? "continue" : "stop",
    input: Object.fromEntries(
      Object.entries(action.config).map(([key, value]) => [key, { kind: "literal" as const, value: value as string }]),
    ),
  };
}

/** trigger -> condition -> (approval) -> actions in order -> end */
function linearGraph(input: { conditions: Conditions; approver?: string; actions: Action[] }): WorkflowGraphV2 {
  const nodes: WorkflowNode[] = [
    { id: "trigger", type: "trigger", event: "application.created" },
    { id: "check", type: "condition", tree: input.conditions },
    ...(input.approver
      ? [{ id: "approve", type: "approval" as const, eligibleActorIds: [input.approver], rule: "any" as const }]
      : []),
    ...input.actions.map((action, index) => actionNode(`action_${index}`, action)),
    { id: "done", type: "end", result: "completed" },
    { id: "stop", type: "end", result: "stopped" },
  ];
  const steps = input.actions.map((_, index) => `action_${index}`);
  return {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes,
    edges: [
      { id: "e_t", source: "trigger", port: "next", target: "check" },
      { id: "e_f", source: "check", port: "false", target: "stop" },
      { id: "e_c", source: "check", port: "true", target: input.approver ? "approve" : steps[0]! },
      ...(input.approver
        ? [
            { id: "e_a", source: "approve", port: "approved", target: steps[0]! },
            { id: "e_r", source: "approve", port: "rejected", target: "stop" },
            { id: "e_x", source: "approve", port: "expired", target: "stop" },
          ]
        : []),
      ...steps.map((id, index) => ({
        id: `e_${id}`,
        source: id,
        port: "success",
        target: steps[index + 1] ?? "done",
      })),
    ],
  };
}

describe.skipIf(!runPipelineIntegration)("a score never rejects without a person (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `score-owner-${fx.workspaceId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, dataRetentionEnabled: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { dataRetentionEnabled: true } });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  /** An application scored 42 by a provider that says no review is needed. */
  async function scoredApplication() {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.insert(aiEvaluations).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      jobId: fx.jobId,
      source: "ai",
      provider: "test",
      modelId: "test",
      score: 42,
      recommendation: "no",
      summary: "Synthetic evaluation",
      requiresHumanReview: false,
    });
    return { applicationId, candidateId };
  }

  async function startRun(input: {
    applicationId: string;
    candidateId: string;
    event?: WorkflowEvent;
    graph?: WorkflowGraphV2;
    v1?: { conditions: Conditions; actions: Action[] };
    parentRunId?: string;
  }) {
    const event = input.event ?? "application.created";
    const recipe = {
      trigger: { event },
      conditions: input.v1?.conditions ?? [],
      actions: input.v1?.actions ?? [],
    };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Score rule",
        triggerEvent: event,
        createdById: fx.userId,
        engineVersion: input.graph ? 2 : 1,
        ...recipe,
      })
      .returning();
    const [version] = input.graph
      ? await db
          .insert(workflowDefinitionVersions)
          .values({
            workspaceId: fx.workspaceId,
            workflowId: workflow!.id,
            name: "Score rule",
            version: 1,
            schemaVersion: 2,
            graph: input.graph,
            contentHash: semanticGraphHash(input.graph),
            publishedAt: new Date(),
            createdById: fx.userId,
            triggerEvent: event,
            ...recipe,
          })
          .returning()
      : [];
    const payload = {
      application: { id: input.applicationId, candidateId: input.candidateId, jobId: fx.jobId },
      candidate: { id: input.candidateId },
    };
    const [run] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        triggerEvent: event,
        triggerPayload: payload,
        parentRunId: input.parentRunId,
        nextAttemptAt: new Date(Date.now() - 60_000),
        ...(input.graph
          ? {
              engineVersion: 2,
              versionId: version!.id,
              logicalStatus: "queued",
              cursorNodeId: input.graph.entryNodeId,
              contextSnapshot: payload,
            }
          : { definitionSnapshot: { ...recipe, createdById: fx.userId } }),
      })
      .returning();
    return run!.id;
  }

  const statusOf = async (applicationId: string) =>
    (await db.select().from(applications).where(eq(applications.id, applicationId)))[0]!.status;
  const executionsOf = (runId: string) =>
    db.select().from(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, runId));

  async function runV2(graph: WorkflowGraphV2, target: { applicationId: string; candidateId: string }, extra = {}) {
    const runId = await startRun({ ...target, graph, ...extra });
    return { runId, result: await runWorkflowV2(runId) };
  }

  it("blocks the rejected status at runtime and runs nothing after it", async () => {
    const target = await scoredApplication();
    const { runId, result } = await runV2(
      linearGraph({ conditions: LOW_SCORE, actions: [{ ...REJECT, continueOnError: true }, TAG] }),
      target,
    );
    expect(result).toEqual({ status: "failed", code: "SCORE_REJECTION_NEEDS_APPROVAL" });
    expect(await statusOf(target.applicationId)).toBe("active");
    const executions = await executionsOf(runId);
    expect(executions.map((row) => row.nodeId).sort()).toEqual(["action_0", "check"]);
    expect(executions.find((row) => row.nodeId === "action_0")?.errorDetails).toMatchObject({ category: "policy" });
  });

  it("rejects once a person approved", async () => {
    const target = await scoredApplication();
    const graph = linearGraph({ conditions: LOW_SCORE, approver: fx.userId, actions: [REJECT] });
    const { runId, result } = await runV2(graph, target);
    expect(result.status).toBe("waiting");
    expect(await statusOf(target.applicationId)).toBe("active");
    expect(
      await resolveWorkflowApproval({ workspaceId: fx.workspaceId, actorId: fx.userId, decision: "approved", runId }),
    ).toBe(1);
    expect(await statusOf(target.applicationId)).toBe("rejected");
  });

  it("decides a stage move by the stored kind, not the name", async () => {
    const stage = async (name: string, kind: "rejected" | "custom", order: number) =>
      (await db.insert(jobStages).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, name, kind, order }).returning())[0]!;
    const misleading = await stage("Strong fit", "rejected", 40);
    const harmless = await stage("Rejected offers follow-up", "custom", 41);
    const move = (config: Record<string, unknown>) =>
      linearGraph({ conditions: LOW_SCORE, actions: [{ type: "move_stage", config, continueOnError: false }] });

    for (const config of [{ toStageId: misleading.id }, { toStageName: "strong fit" }, { toStageKind: "rejected" }]) {
      const target = await scoredApplication();
      const { result } = await runV2(move(config), target);
      expect(result).toMatchObject({ status: "failed", code: "SCORE_REJECTION_NEEDS_APPROVAL" });
      expect(await statusOf(target.applicationId)).toBe("active");
      const issues = validateGraphForPublish(
        { name: "Score rule", graph: move(config) },
        getAutomationTool,
        await rejectingMoveNodeIds(move(config), fx.workspaceId),
      );
      expect(issues.map((issue) => issue.code)).toEqual(["scoreRejectionApprovalRequired"]);
    }

    const target = await scoredApplication();
    const { result } = await runV2(move({ toStageId: harmless.id }), target);
    expect(result.status).toBe("succeeded");
    expect(await rejectingMoveNodeIds(move({ toStageId: harmless.id }), fx.workspaceId)).toEqual(new Set());
  });

  it("does not erase from a score, even with automatic erasure", async () => {
    const target = await scoredApplication();
    const { result } = await runV2(
      linearGraph({
        conditions: LOW_SCORE,
        actions: [{ type: "erase_candidate_data", config: { executionMode: "automatic" }, continueOnError: false }],
      }),
      target,
    );
    expect(result).toMatchObject({ status: "failed", code: "SCORE_REJECTION_NEEDS_APPROVAL" });
    expect(
      await db.select().from(candidateDeletionJobs).where(eq(candidateDeletionJobs.candidateId, target.candidateId)),
    ).toEqual([]);
  });

  it("follows a score through the workflow run that caused this one", async () => {
    const childOf = (parentRunId: string, target: { applicationId: string; candidateId: string }) =>
      runV2(linearGraph({ conditions: NOT_SCORE, actions: [REJECT] }), target, { parentRunId });

    const scored = await scoredApplication();
    const parent = await runV2(linearGraph({ conditions: LOW_SCORE, actions: [TAG] }), scored);
    expect(parent.result.status).toBe("succeeded");
    expect((await childOf(parent.runId, scored)).result).toMatchObject({ code: "SCORE_REJECTION_NEEDS_APPROVAL" });
    expect(await statusOf(scored.applicationId)).toBe("active");

    const legacy = await scoredApplication();
    const legacyParent = await startRun({ ...legacy, v1: { conditions: LOW_SCORE, actions: [TAG] } });
    expect((await childOf(legacyParent, legacy)).result).toMatchObject({ code: "SCORE_REJECTION_NEEDS_APPROVAL" });

    const plain = await scoredApplication();
    const plainParent = await runV2(linearGraph({ conditions: NOT_SCORE, actions: [TAG] }), plain);
    expect((await childOf(plainParent.runId, plain)).result.status).toBe("succeeded");
    expect(await statusOf(plain.applicationId)).toBe("rejected");
  });

  it("keeps rejections that do not use a score", async () => {
    const target = await scoredApplication();
    const { result } = await runV2(linearGraph({ conditions: NOT_SCORE, actions: [REJECT] }), target);
    expect(result.status).toBe("succeeded");
    expect(await statusOf(target.applicationId)).toBe("rejected");
  });

  describe("v1 engine", () => {
    const run = async (
      target: { applicationId: string; candidateId: string },
      v1: { conditions: Conditions; actions: Action[] },
    ) => (await runWorkflow(await startRun({ ...target, v1 }))).status;

    it("blocks every rejection when the conditions use evaluation data", async () => {
      const rejections: Action[] = [
        REJECT,
        { type: "move_stage", config: { toStageId: fx.stages.rejected!.id }, continueOnError: false },
        { type: "erase_candidate_data", config: { executionMode: "automatic" }, continueOnError: false },
      ];
      for (const action of rejections) {
        const target = await scoredApplication();
        expect(await run(target, { conditions: LOW_SCORE, actions: [action] }), action.type).toBe("failed");
        expect(await statusOf(target.applicationId)).toBe("active");
      }
    });

    it("keeps rejections that do not use a score", async () => {
      const target = await scoredApplication();
      expect(await run(target, { conditions: NOT_SCORE, actions: [REJECT] })).toBe("succeeded");
      expect(await statusOf(target.applicationId)).toBe("rejected");
    });
  });
});
