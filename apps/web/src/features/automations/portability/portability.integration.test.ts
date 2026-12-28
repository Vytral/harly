import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, eq, sql } from "drizzle-orm";

import {
  customRoles,
  db,
  emailTemplates,
  jobStages,
  member,
  user,
  workflowDefinitionVersions,
  workflowDefinitions,
  workflowRuns,
  workflowWebhookEndpoints,
} from "@harly/db";

import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { getRolePolicy } from "@/features/workspaces/permissions-server";
import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { createWorkflow, getWorkflow, rollbackWorkflow } from "../data";
import { approveDraft, publishDraft, requestDraftApproval, saveWorkflowDraft } from "../definition/service";
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import { diffVersions, duplicateWorkflow, exportWorkflow, importWorkflow, listVersionSummaries, previewImport } from "./data";

const tag = randomUUID().slice(0, 8);

describe.skipIf(!runPipelineIntegration)("automation portability (database)", () => {
  let fx: AuthorizationFixture;
  let other: AuthorizationFixture;
  const owner = `port-owner-${tag}`;
  const reviewer = `port-reviewer-${tag}`;
  const builder = `port-builder-${tag}`;
  const viewer = `port-viewer-${tag}`;
  const stranger = `port-stranger-${tag}`;
  let stageId: string;
  let templateId: string;

  async function addMember(workspaceId: string, userId: string, role: string) {
    const now = new Date();
    await db.insert(user).values({ id: userId, name: userId, email: `${userId}@example.test`, createdAt: now, updatedAt: now });
    await db.insert(member).values({ id: `m-${userId}`, organizationId: workspaceId, userId, role, createdAt: now, updatedAt: now });
  }

  async function actor(workspaceId: string, userId: string, role: string): Promise<WorkspaceSearchActor> {
    const policy = await getRolePolicy(workspaceId, role);
    return { workspaceId, userId, permissions: policy.permissions, scope: policy.scope };
  }
  const asOwner = () => actor(fx.workspaceId, owner, "owner");
  const asBuilder = () => actor(fx.workspaceId, builder, `builder-${tag}`);
  const asStranger = () => actor(other.workspaceId, stranger, "owner");

  function graph(): WorkflowGraphV2 {
    return {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event: "application.created", filter: { jobId: fx.jobA } },
        {
          id: "move",
          type: "action",
          actionType: "move_stage",
          toolVersion: 1,
          failurePolicy: "stop",
          input: {
            toStageId: { kind: "literal", value: stageId },
            rejectionReasonCode: { kind: "literal", value: "other" },
          },
        },
        {
          id: "mail",
          type: "action",
          actionType: "send_email",
          toolVersion: 1,
          failurePolicy: "stop",
          input: { templateId: { kind: "literal", value: templateId } },
        },
        {
          id: "offer",
          type: "action",
          actionType: "create_offer",
          toolVersion: 1,
          failurePolicy: "stop",
          input: { title: { kind: "literal", value: "Engineer" }, salaryAmount: { kind: "literal", value: 91234 } },
        },
        { id: "end", type: "end", result: "completed" },
      ],
      edges: [
        { id: "a", source: "trigger", port: "next", target: "move" },
        { id: "b", source: "move", port: "success", target: "mail" },
        { id: "c", source: "mail", port: "success", target: "offer" },
        { id: "d", source: "offer", port: "success", target: "end" },
      ],
    };
  }

  async function makeWorkflow(name: string) {
    return createWorkflow({
      workspaceId: fx.workspaceId,
      createdById: owner,
      graph: graph(),
      values: { name, enabled: false, trigger: { event: "application.created" }, conditions: [], actions: [] },
    });
  }

  async function publish(id: string) {
    const current = await getWorkflow({ workspaceId: fx.workspaceId, id });
    const args = { workspaceId: fx.workspaceId, id, expectedRevision: current.draftRevision };
    await requestDraftApproval({ ...args, requesterId: owner });
    await approveDraft({ ...args, approverId: reviewer });
    return publishDraft({ ...args, publisherId: owner });
  }

  const auditOf = async (workspaceId: string, resourceId: string) =>
    Array.from(
      await db.execute<{ action: string }>(
        sql`select action from audit_logs where workspace_id = ${workspaceId} and resource_id = ${resourceId}`,
      ),
      (row) => row.action,
    );

  const count = async (workspaceId: string) =>
    (await db.select({ id: workflowDefinitions.id }).from(workflowDefinitions).where(eq(workflowDefinitions.workspaceId, workspaceId)))
      .length;

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    other = await createAuthorizationFixture();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: `builder-${tag}`,
      name: "Builder",
      permissions: ["automations:manage"],
      scope: { jobAccess: "all", departments: ["Sales"], regions: [] },
    });
    await addMember(fx.workspaceId, owner, "owner");
    await addMember(fx.workspaceId, reviewer, "admin");
    await addMember(fx.workspaceId, builder, `builder-${tag}`);
    await addMember(fx.workspaceId, viewer, "viewer");
    await addMember(other.workspaceId, stranger, "owner");
    const [stage] = await db
      .insert(jobStages)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobA, name: "Portability screen", kind: "screening", order: 20 })
      .returning({ id: jobStages.id });
    stageId = stage!.id;
    const [template] = await db
      .insert(emailTemplates)
      .values({ workspaceId: fx.workspaceId, name: `Hello ${tag}`, subject: "Hello", body: "Hello", type: "general" })
      .returning({ id: emailTemplates.id });
    templateId = template!.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const id of [owner, reviewer, builder, viewer, stranger]) await db.delete(user).where(eq(user.id, id));
    await fx?.cleanup();
    await other?.cleanup();
  });

  it("refuses without automations:manage and across workspaces", async () => {
    const flow = await makeWorkflow("Guarded");
    const nobody = await actor(fx.workspaceId, viewer, "viewer");
    expect(actorHasPermission(nobody, "automations:manage")).toBe(false);
    const content = (await exportWorkflow(await asOwner(), flow.id)).content;
    for (const attempt of [
      () => duplicateWorkflow(nobody, flow.id),
      () => exportWorkflow(nobody, flow.id),
      () => previewImport(nobody, content),
      () => importWorkflow(nobody, content),
      () => listVersionSummaries(nobody, flow.id),
      () => diffVersions(nobody, flow.id, "draft", "draft"),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: "forbidden" });
    }
    const foreign = await asStranger();
    for (const attempt of [
      () => duplicateWorkflow(foreign, flow.id),
      () => exportWorkflow(foreign, flow.id),
      () => listVersionSummaries(foreign, flow.id),
      () => diffVersions(foreign, flow.id, "draft", "draft"),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: "not_found" });
    }
  });

  it("duplicates a published automation as a draft with its own history", async () => {
    const flow = await makeWorkflow("Original");
    await publish(flow.id);
    await db.insert(workflowWebhookEndpoints).values({
      workspaceId: fx.workspaceId,
      workflowId: flow.id,
      name: "In",
      tokenHash: `hash-${tag}`,
      tokenPrefix: "abc",
      secretCiphertext: "c",
      secretIv: "i",
      secretTag: "t",
    } as never);
    const copy = await duplicateWorkflow(await asOwner(), flow.id);
    expect(copy.webhookEndpoints).toBe(1);
    const stored = await getWorkflow({ workspaceId: fx.workspaceId, id: copy.id });
    expect(stored).toMatchObject({ status: "draft", enabled: false, publishedVersionId: null, publishedAt: null });
    expect(stored.graph).toEqual((await getWorkflow({ workspaceId: fx.workspaceId, id: flow.id })).graph);
    for (const table of [workflowDefinitionVersions, workflowRuns, workflowWebhookEndpoints]) {
      expect(await db.select().from(table).where(eq(table.workflowId, copy.id))).toEqual([]);
    }
    expect(await auditOf(fx.workspaceId, copy.id)).toContain("automation.duplicated");
  });

  it("exports no ids and imports the same automation back as a draft", async () => {
    const flow = await makeWorkflow(`Same place ${tag}`);
    const exported = await exportWorkflow(await asOwner(), flow.id);
    for (const id of [fx.workspaceId, fx.jobA, stageId, templateId, owner]) expect(exported.content).not.toContain(id);
    const preview = await previewImport(await asOwner(), exported.content);
    // "other" is a default reason this workspace never stored.
    expect(preview.refs.map((ref) => ref.certain).sort()).toEqual([fx.jobA, stageId, templateId, "other"].sort());
    const before = await count(fx.workspaceId);
    const imported = await importWorkflow(await asOwner(), exported.content);
    expect(await count(fx.workspaceId)).toBe(before + 1);
    expect(imported.incompleteStepIds).toEqual([]);
    const stored = await getWorkflow({ workspaceId: fx.workspaceId, id: imported.id });
    expect(stored).toMatchObject({ status: "draft", enabled: false, publishedVersionId: null });
    expect(stored.graph).toEqual(flow.graph);
    expect(await auditOf(fx.workspaceId, flow.id)).toContain("automation.exported");
    expect(await auditOf(fx.workspaceId, imported.id)).toContain("automation.imported");
  });

  it("leaves references unfilled in another workspace and refuses to publish them", async () => {
    const flow = await makeWorkflow("Elsewhere");
    const { content } = await exportWorkflow(await asOwner(), flow.id);
    const foreign = await asStranger();
    const preview = await previewImport(foreign, content);
    expect(preview.refs.filter((ref) => ref.certain !== null).map((ref) => ref.resource)).toEqual(["rejectionReason"]);
    const offered = preview.refs.flatMap((ref) => ref.options.map((option) => option.id));
    for (const id of [fx.jobA, stageId, templateId]) expect(offered).not.toContain(id);
    // A choice taken from the other workspace is refused, and nothing is written.
    const before = await count(other.workspaceId);
    const stageRef = preview.refs.find((ref) => ref.resource === "stage")!.ref;
    await expect(importWorkflow(foreign, content, { [stageRef]: stageId })).rejects.toMatchObject({ code: "unprocessable" });
    expect(await count(other.workspaceId)).toBe(before);

    const imported = await importWorkflow(foreign, content);
    expect(imported.incompleteStepIds.sort()).toEqual(["mail", "move", "trigger"]);
    const stored = await getWorkflow({ workspaceId: other.workspaceId, id: imported.id });
    await expect(
      requestDraftApproval({
        workspaceId: other.workspaceId,
        id: imported.id,
        requesterId: stranger,
        expectedRevision: stored.draftRevision,
      }),
    ).rejects.toMatchObject({ code: "unprocessable" });
  });

  it("keeps what the actor may not see out of the file, the preview and the comparison", async () => {
    const flow = await makeWorkflow("Restricted");
    const limited = await asBuilder();
    const exported = await exportWorkflow(limited, flow.id);
    expect(exported.content).not.toContain("91234");
    // Job A is outside the builder's department: neither it nor its stage is named.
    expect(exported.content).not.toContain("Portability screen");
    const preview = await previewImport(limited, exported.content);
    const offered = preview.refs.flatMap((ref) => ref.options.map((option) => option.id));
    expect(offered).not.toContain(fx.jobA);
    expect(offered).not.toContain(stageId);

    const changed = graph();
    const offer = changed.nodes.find((node) => node.id === "offer")!;
    if (offer.type === "action") offer.input.salaryAmount = { kind: "literal", value: 95555 };
    const move = changed.nodes.find((node) => node.id === "move")!;
    if (move.type === "action") move.failurePolicy = "continue";
    await publish(flow.id);
    const current = await getWorkflow({ workspaceId: fx.workspaceId, id: flow.id });
    await saveWorkflowDraft({
      workspaceId: fx.workspaceId,
      id: flow.id,
      patch: {},
      graph: changed,
      expectedRevision: current.draftRevision,
      actorId: owner,
    });
    const hidden = await diffVersions(limited, flow.id, "published", "draft");
    expect(hidden.withheld).toBe(true);
    // The offer step differs only in what the builder may not see.
    expect(hidden.changed.map((step) => step.after.id)).toEqual(["move"]);
    expect(JSON.stringify(hidden)).not.toMatch(/91234|95555|Portability screen/);
    const full = await diffVersions(await asOwner(), flow.id, "published", "draft");
    expect(full.changed.map((step) => step.after.id)).toEqual(["move", "offer"]);
    expect(JSON.stringify(full)).toContain("Portability screen");
  });

  it("restores a version as a draft and leaves what is live", async () => {
    const flow = await makeWorkflow("Restored");
    const published = await publish(flow.id);
    const current = await getWorkflow({ workspaceId: fx.workspaceId, id: flow.id });
    const changed = graph();
    changed.nodes = changed.nodes.filter((node) => node.id !== "offer");
    changed.edges = changed.edges.filter((edge) => edge.id !== "d");
    changed.edges.find((edge) => edge.id === "c")!.target = "end";
    await saveWorkflowDraft({
      workspaceId: fx.workspaceId,
      id: flow.id,
      patch: {},
      graph: changed,
      expectedRevision: current.draftRevision,
      actorId: owner,
    });
    const diff = await diffVersions(await asOwner(), flow.id, 1, "draft");
    expect([diff.removed.map((node) => node.id), diff.added, diff.moved]).toEqual([["offer"], [], []]);
    await rollbackWorkflow({ workspaceId: fx.workspaceId, workflowId: flow.id, version: 1, actorId: owner });
    expect((await diffVersions(await asOwner(), flow.id, "published", "draft")).changed).toEqual([]);
    const [row] = await db
      .select()
      .from(workflowDefinitions)
      .where(and(eq(workflowDefinitions.workspaceId, fx.workspaceId), eq(workflowDefinitions.id, flow.id)));
    expect(row!.publishedVersionId).toBe(published.publishedVersionId);
    expect(await listVersionSummaries(await asOwner(), flow.id)).toEqual([
      expect.objectContaining({ version: 1, live: true }),
    ]);
  });
});
