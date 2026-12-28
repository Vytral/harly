import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  customRoles,
  db,
  member,
  notifications,
  user,
  workflowApprovalVotes,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { resolveActorAccess } from "@/features/workspaces/actor-access";

import { listPendingWorkflowApprovals } from "./data";
import { createWorkflowWithDraft, approveDraft, publishDraft, requestDraftApproval, saveWorkflowDraft } from "./definition/service";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { emptyLayout } from "./definition/schema-v2";
import { runAsProblems, transferWorkflowOwner } from "./run-as";
import { evaluateWorkflowHealth, sweepAutomationNotices } from "./runtime/health";
import { resolveWorkflowApproval } from "./runtime/worker";

vi.mock("server-only", () => ({}));

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("automation alerts, approvals and run as (database)", () => {
  let fx: PipelineFixture;
  const people = {} as Record<"owner" | "second" | "builder" | "plain" | "limited" | "limitedAdmin" | "reviewer", string>;

  async function addMember(key: keyof typeof people, role: string) {
    const id = `${key}-${fx.workspaceId}`;
    await db.insert(user).values({ id, name: key, email: `${key}.${fx.workspaceId}@example.test`, emailVerified: true });
    await db.insert(member).values({ id: `m-${id}`, organizationId: fx.workspaceId, userId: id, role, createdAt: new Date() });
    people[key] = id;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    people.owner = fx.userId;
    await db.insert(member).values({ id: `m-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
    // `builder` manages automations and nothing else; `plain` has no permission;
    // `limited` manages automations and candidates, in another department only.
    const scoped = { jobAccess: "all" as const, departments: ["Nowhere"], regions: [] };
    await db.insert(customRoles).values(
      (
        [
          ["builder", ["automations:manage"], {}],
          ["plain", [], {}],
          ["reviewer", [], scoped],
          ["limited", ["automations:manage", "candidates:edit", "candidates:view"], scoped],
        ] as const
      ).map(([key, permissions, scope]) => ({ workspaceId: fx.workspaceId, key, name: key, permissions: [...permissions], scope })),
    );
    await addMember("second", "admin");
    await addMember("builder", "builder");
    await addMember("plain", "plain");
    await addMember("limited", "limited");
    await addMember("limitedAdmin", "limited");
    await addMember("reviewer", "reviewer");
  });
  afterAll(async () => {
    await fx?.cleanup();
    for (const id of Object.values(people).filter((id) => id !== fx.userId)) {
      await db.delete(user).where(eq(user.id, id));
    }
  });

  const graph = (approvers?: string[], rule: "any" | "all" = "any"): WorkflowGraphV2 => ({
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: "application.created" },
      ...(approvers ? [{ id: "approval", type: "approval" as const, eligibleActorIds: approvers, rule, deadlineHours: 48 }] : []),
      { id: "tag", type: "action", actionType: "add_tag", toolVersion: 1, failurePolicy: "stop", input: { label: { kind: "literal", value: "seen" } } },
      { id: "end", type: "end", result: "completed" },
    ],
    edges: approvers
      ? [
          { id: "e1", source: "trigger", port: "next", target: "approval" },
          { id: "e2", source: "approval", port: "approved", target: "tag" },
          { id: "e3", source: "approval", port: "rejected", target: "end" },
          { id: "e4", source: "approval", port: "expired", target: "end" },
          { id: "e5", source: "tag", port: "success", target: "end" },
        ]
      : [
          { id: "e1", source: "trigger", port: "next", target: "tag" },
          { id: "e2", source: "tag", port: "success", target: "end" },
        ],
  });

  /** Published by the owner and approved by the second admin. */
  async function publish(name: string, approvers?: string[], rule?: "any" | "all") {
    const draft = await createWorkflowWithDraft({
      workspaceId: fx.workspaceId,
      createdById: people.owner,
      values: { name, enabled: false, trigger: { event: "application.created" }, conditions: [], actions: [{ type: "add_tag", config: { label: "seen" }, continueOnError: false }] },
      graph: graph(approvers, rule),
      layout: emptyLayout(),
    });
    const ref = { workspaceId: fx.workspaceId, id: draft.id, expectedRevision: draft.draftRevision };
    await requestDraftApproval({ ...ref, requesterId: people.owner });
    await approveDraft({ ...ref, approverId: people.second });
    return publishDraft({ ...ref, publisherId: people.owner });
  }

  async function addRun(workflowId: string, status: "failed" | "succeeded", finishedAt: Date, logicalStatus?: string) {
    const [run] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId,
        triggerEvent: "application.created",
        triggerPayload: {},
        status,
        logicalStatus: (logicalStatus ?? status) as "failed",
        startedAt: finishedAt,
        finishedAt,
      })
      .returning();
    return run!.id;
  }

  const notices = (type: string) =>
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, type)));

  it("announces one failing episode once, ends it on success, and pauses nothing", async () => {
    const workflow = await publish("Failing");
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) await addRun(workflow.id, "failed", new Date(now - 10_000 + i));
    expect(await evaluateWorkflowHealth(fx.workspaceId, workflow.id)).toBe(false);
    await addRun(workflow.id, "failed", new Date(now - 5000));
    const both = await Promise.all([1, 2].map(() => evaluateWorkflowHealth(fx.workspaceId, workflow.id)));
    expect(both.filter(Boolean)).toHaveLength(1);
    await addRun(workflow.id, "failed", new Date(now - 4000));
    expect(await evaluateWorkflowHealth(fx.workspaceId, workflow.id)).toBe(false);
    expect((await notices("automation.failing")).map((row) => row.userId).sort()).toEqual([people.owner, people.second].sort());

    await addRun(workflow.id, "succeeded", new Date());
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    const [after] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, workflow.id));
    expect(after).toMatchObject({ lastAlertedAt: null, status: "published", enabled: true });
    for (let i = 0; i < 5; i += 1) await addRun(workflow.id, "failed", new Date(Date.now() + i));
    await sweepAutomationNotices({ workspaceId: fx.workspaceId, now: new Date(Date.now() + 1000) });
    expect(await notices("automation.failing")).toHaveLength(4);
  });

  it("asks the owner to check an uncertain run, once", async () => {
    const workflow = await publish("Uncertain");
    await addRun(workflow.id, "failed", new Date(), "uncertain");
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    expect((await notices("automation.needs_reconciliation")).map((row) => row.userId)).toEqual([people.owner]);
  });

  async function waiting(workflow: { id: string; publishedVersionId: string | null }, approvers: string[], rule: "any" | "all") {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const [run] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow.id,
        versionId: workflow.publishedVersionId,
        engineVersion: 2,
        triggerEvent: "application.created",
        triggerPayload: {},
        applicationId: target.applicationId,
        candidateId: target.candidateId,
        status: "running",
        logicalStatus: "waiting",
        cursorNodeId: "approval",
        contextSnapshot: {},
      })
      .returning();
    const [execution] = await db
      .insert(workflowNodeExecutions)
      .values({
        workspaceId: fx.workspaceId,
        runId: run!.id,
        nodeId: "approval",
        effectKey: `${run!.id}:approval`,
        status: "waiting",
        waitingKind: "approval",
        deadlineAt: new Date(Date.now() + 48 * HOUR),
        inputSnapshot: { eligibleActorIds: approvers, rule },
      })
      .returning();
    await db
      .insert(workflowNodeAttempts)
      .values({ workspaceId: fx.workspaceId, executionId: execution!.id, attemptNo: 1, fenceToken: 1, status: "waiting" });
    return { runId: run!.id, executionId: execution!.id };
  }

  const vote = (runId: string, actorId: string, onRecorded?: () => void) =>
    resolveWorkflowApproval({ workspaceId: fx.workspaceId, actorId, decision: "approved", runId, onRecorded });
  const votes = (executionId: string) =>
    db.select().from(workflowApprovalVotes).where(eq(workflowApprovalVotes.executionId, executionId));

  it("tells an approver without any permission, reminds once, and lets them decide", async () => {
    const approvers = [people.plain];
    const workflow = await publish("Approval", approvers);
    const { runId, executionId } = await waiting(workflow, approvers, "any");
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    expect((await notices("automation.approval_requested")).map((row) => row.userId)).toEqual([people.plain]);
    const soon = new Date(Date.now() + 45 * HOUR);
    await sweepAutomationNotices({ workspaceId: fx.workspaceId, now: soon });
    await sweepAutomationNotices({ workspaceId: fx.workspaceId, now: soon });
    expect((await notices("automation.approval_expiring")).map((row) => row.userId)).toEqual([people.plain]);

    expect(await vote(runId, people.builder)).toBe(0);
    expect(await vote(runId, people.plain)).toBe(1);
    expect(await votes(executionId)).toHaveLength(1);
  });

  it("keeps both votes when two decide at once", async () => {
    const approvers = [people.plain, people.second];
    const workflow = await publish("Both", approvers, "all");
    const { runId, executionId } = await waiting(workflow, approvers, "all");
    let recorded = 0;
    const done = await Promise.all(approvers.map((id) => vote(runId, id, () => (recorded += 1))));
    expect(await votes(executionId)).toHaveLength(2);
    expect(done[0]! + done[1]!).toBe(1);
    expect(recorded).toBe(1);
  });

  it("decides once when either of two may", async () => {
    const approvers = [people.plain, people.second];
    const workflow = await publish("Either", approvers);
    const { runId, executionId } = await waiting(workflow, approvers, "any");
    const done = await Promise.all(approvers.map((id) => vote(runId, id)));
    expect(done[0]! + done[1]!).toBe(1);
    expect(await votes(executionId)).toHaveLength(1);
  });

  it("refuses a late decision, a suspended approver and one whose role lost the record", async () => {
    const approvers = [people.plain, people.limited, people.reviewer];
    const workflow = await publish("Refused", approvers);
    const { runId, executionId } = await waiting(workflow, approvers, "any");
    expect(await vote(runId, people.limited)).toBe(0);
    const listedFor = async (id: string) =>
      (await listPendingWorkflowApprovals({ actor: (await resolveActorAccess(fx.workspaceId, id))! })).map((row) => row.runId);
    // Listed, but their role does not reach the record: nothing to see.
    expect(await listedFor(people.reviewer)).not.toContain(runId);
    expect(await listedFor(people.plain)).toContain(runId);
    await db.update(member).set({ status: "suspended" }).where(eq(member.userId, people.plain));
    expect(await vote(runId, people.plain)).toBe(0);
    await sweepAutomationNotices({ workspaceId: fx.workspaceId });
    const stuck = (await notices("automation.approval_requested")).filter((row) => row.dedupeKey?.endsWith(":stuck"));
    expect(stuck.map((row) => row.userId)).toContain(people.owner);
    await db.update(member).set({ status: "active" }).where(eq(member.userId, people.plain));
    await db.update(workflowNodeExecutions).set({ deadlineAt: new Date(Date.now() - 1000) }).where(eq(workflowNodeExecutions.id, executionId));
    expect(await vote(runId, people.plain)).toBe(0);
    expect(await votes(executionId)).toHaveLength(0);
  });

  const transfer = (id: string, actorId: string, newOwnerId: string) =>
    transferWorkflowOwner({ workspaceId: fx.workspaceId, id, actorId, newOwnerId });

  it("hands an automation over only to and by people who can do what it does", async () => {
    const workflow = await publish("Owned");
    // Not an automations manager.
    await expect(transfer(workflow.id, people.plain, people.second)).rejects.toMatchObject({ code: "forbidden" });
    // Cannot tag candidates, so cannot give it to somebody who can.
    await expect(transfer(workflow.id, people.builder, people.second)).rejects.toMatchObject({ code: "forbidden" });
    // Nor can it be given to somebody who cannot.
    await expect(transfer(workflow.id, people.owner, people.builder)).rejects.toMatchObject({ code: "unprocessable" });
    // Holds the permission but sees one department: not to somebody who sees all.
    await expect(transfer(workflow.id, people.limited, people.second)).rejects.toMatchObject({ code: "forbidden" });
    await transfer(workflow.id, people.limited, people.limitedAdmin);

    const result = await transfer(workflow.id, people.owner, people.second);
    expect(result).toMatchObject({ previousOwnerId: people.limitedAdmin });
    const [after] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, workflow.id));
    const [version] = await db.select().from(workflowDefinitionVersions).where(eq(workflowDefinitionVersions.id, after!.publishedVersionId!));
    expect(after).toMatchObject({ createdById: people.second, status: "published" });
    expect(version).toMatchObject({ createdById: people.second, version: result.version });
  });

  it("does not let an edit borrow the powers of whoever it runs as", async () => {
    const workflow = await publish("Borrowed");
    const changed = graph();
    changed.nodes[1] = { ...changed.nodes[1]!, input: { label: { kind: "literal", value: "mine" } } } as (typeof changed.nodes)[number];
    const saved = await saveWorkflowDraft({ workspaceId: fx.workspaceId, id: workflow.id, patch: {}, graph: changed, actorId: people.builder });
    const ref = { workspaceId: fx.workspaceId, id: workflow.id, expectedRevision: saved.draftRevision };
    await requestDraftApproval({ ...ref, requesterId: people.builder });
    await approveDraft({ ...ref, approverId: people.limited });
    await expect(publishDraft({ ...ref, publisherId: people.builder })).rejects.toMatchObject({ code: "forbidden" });
    // Somebody who can do it takes part.
    await publishDraft({ ...ref, publisherId: people.second });
  });

  it("flags a member who left, was suspended or demoted before anything fails", async () => {
    const workflow = await publish("Flagged");
    const flag = async () => {
      const [row] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, workflow.id));
      return (await runAsProblems(fx.workspaceId, [row!])).get(workflow.id);
    };
    await transfer(workflow.id, people.owner, people.second);
    expect(await flag()).toBeUndefined();
    await db.update(member).set({ role: "plain" }).where(eq(member.userId, people.second));
    expect(await flag()).toBe("cannot");
    await db.update(member).set({ status: "suspended" }).where(eq(member.userId, people.second));
    expect(await flag()).toBe("gone");
    await db.update(member).set({ status: "active", role: "admin" }).where(eq(member.userId, people.second));
  });
});
