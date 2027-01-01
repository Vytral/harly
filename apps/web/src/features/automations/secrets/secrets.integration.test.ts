import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import {
  applications,
  customRoles,
  db,
  member,
  user,
  workflowDefinitions,
  workflowRuns,
  workspaceSecrets,
} from "@harly/db";

import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const { safeFetchWebhook } = vi.hoisted(() => ({ safeFetchWebhook: vi.fn() }));
vi.mock("@/lib/ssrf", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  safeFetchWebhook,
}));

import {
  approveDraft,
  createWorkflowWithDraft,
  publishDraft,
  requestDraftApproval,
  rollbackVersionToDraft,
  saveWorkflowDraft,
} from "../definition/service";
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import { dispatchWorkflowEvent } from "../dispatch";
import { createRun, runWorkflow } from "../engine";
import {
  createSecret,
  deleteSecret,
  listSecrets,
  listSecretUsage,
  replaceSecretValue,
  updateSecret,
} from "./data";

const tag = randomUUID().slice(0, 8);
// Other suites keep canaries of their own in the same database, so this run's
// marker is unique from its first character.
const CANARY = `~${tag}-canary-Zq81x`;
/** Short enough to catch a value cut off by a preview limit. */
const CANARY_START = CANARY.slice(0, 7);

function httpGraph(url: string, body = "{{secrets.API_TOKEN}}"): WorkflowGraphV2 {
  return {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: "application.created" },
      {
        id: "call",
        type: "action",
        actionType: "http_request",
        toolVersion: 1,
        failurePolicy: "stop",
        input: {
          url: { kind: "literal", value: url },
          method: { kind: "literal", value: "POST" },
          headers: { kind: "literal", value: "Authorization: Bearer {{secrets.API_TOKEN}}" },
          body: { kind: "literal", value: body },
        },
      },
      { id: "end", type: "end", result: "completed" },
    ],
    edges: [
      { id: "e1", source: "trigger", port: "next", target: "call" },
      { id: "e2", source: "call", port: "success", target: "end" },
    ],
  };
}

const values = (name: string) => ({
  name,
  enabled: false,
  trigger: { event: "application.created" as const },
  conditions: [],
  actions: [],
});

/** Every row of every table, as text. */
async function databaseText(): Promise<string> {
  const tables = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  let text = "";
  for (const { table_name } of Array.from(tables)) {
    const rows = await db.execute<{ row: string }>(
      sql.raw(`select row_to_json(t)::text as row from "${table_name}" t`),
    );
    text += Array.from(rows, (item) => item.row).join("\n");
  }
  return text;
}

describe.skipIf(!runPipelineIntegration)("automation secrets (database)", () => {
  let fx: AuthorizationFixture;
  let other: AuthorizationFixture;
  const admin = `secrets-admin-${tag}`;
  const approver = `secrets-approver-${tag}`;
  const editor = `secrets-editor-${tag}`;
  const otherAdmin = `secrets-other-${tag}`;
  const logged: string[] = [];

  const actor = (actorId: string) => ({ workspaceId: fx.workspaceId, actorId });

  async function addMember(workspaceId: string, userId: string, role: string) {
    const now = new Date();
    await db.insert(user).values({
      id: userId,
      name: userId,
      email: `${userId}@example.test`,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({
      id: `m-${userId}`,
      organizationId: workspaceId,
      userId,
      role,
      createdAt: now,
      updatedAt: now,
    });
  }

  beforeAll(async () => {
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    fx = await createAuthorizationFixture();
    other = await createAuthorizationFixture();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: `editor-${tag}`,
      name: "Editor",
      permissions: ["automations:manage"],
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    await addMember(fx.workspaceId, admin, "owner");
    await addMember(fx.workspaceId, approver, "admin");
    await addMember(fx.workspaceId, editor, `editor-${tag}`);
    await addMember(other.workspaceId, otherAdmin, "owner");
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const id of [admin, approver, editor, otherAdmin]) {
      await db.delete(user).where(eq(user.id, id));
    }
    await fx?.cleanup();
    await other?.cleanup();
  });

  const current = async (name: string) =>
    (await listSecrets(actor(admin))).find((secret) => secret.name === name)!;

  async function publish(id: string, revision: number) {
    const args = { workspaceId: fx.workspaceId, id, expectedRevision: revision };
    await requestDraftApproval({ ...args, requesterId: admin }).catch((error) => {
      throw new Error(JSON.stringify(error.details));
    });
    await approveDraft({ ...args, approverId: approver });
    return publishDraft({ ...args, publisherId: admin });
  }

  it("stores the value encrypted and never returns it", async () => {
    await createSecret(actor(admin), { name: "API_TOKEN", description: "Partner", value: CANARY });
    const listed = await listSecrets(actor(admin));
    expect(listed).toEqual([
      expect.objectContaining({ name: "API_TOKEN", description: "Partner", createdByName: admin, usedBy: [] }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(CANARY);
    const [row] = await db
      .select()
      .from(workspaceSecrets)
      .where(eq(workspaceSecrets.workspaceId, fx.workspaceId));
    expect(JSON.stringify(row)).not.toContain(CANARY);
  });

  it("refuses members without integrations:manage and other workspaces", async () => {
    const secret = await current("API_TOKEN");
    const version = { id: secret.id, expectedUpdatedAt: secret.updatedAt };
    for (const intruder of [actor(editor), actor(otherAdmin), actor("nobody")]) {
      await expect(listSecrets(intruder)).rejects.toMatchObject({ code: "forbidden" });
      await expect(createSecret(intruder, { name: "X", value: CANARY })).rejects.toMatchObject({ code: "forbidden" });
      await expect(replaceSecretValue(intruder, { ...version, value: CANARY })).rejects.toMatchObject({ code: "forbidden" });
      await expect(updateSecret(intruder, { ...version, name: "Y" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(listSecretUsage(intruder, secret.id)).rejects.toMatchObject({ code: "forbidden" });
      await expect(deleteSecret(intruder, { ...version, acknowledgedWorkflowIds: [] })).rejects.toMatchObject({ code: "forbidden" });
    }
    // An administrator elsewhere cannot reach this secret by id.
    const foreign = { workspaceId: other.workspaceId, actorId: otherAdmin };
    expect(await listSecrets(foreign)).toEqual([]);
    await expect(replaceSecretValue(foreign, { ...version, value: CANARY })).rejects.toMatchObject({ code: "not_found" });
    await expect(listSecretUsage(foreign, secret.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteSecret(foreign, { ...version, acknowledgedWorkflowIds: [] })).rejects.toMatchObject({ code: "not_found" });
    expect((await current("API_TOKEN")).updatedAt).toBe(secret.updatedAt);
  });

  it("validates names and values without quoting the value", async () => {
    for (const name of ["", "1ABC", "A B", "a".repeat(129)]) {
      await expect(createSecret(actor(admin), { name, value: CANARY })).rejects.toMatchObject({ code: "unprocessable" });
    }
    for (const value of ["short", `${CANARY}\nnext`, `${CANARY} `, `${CANARY}é`, CANARY.repeat(500)]) {
      const error = await createSecret(actor(admin), { name: "BAD", value }).catch((e: Error) => e);
      expect(error).toMatchObject({ code: "unprocessable" });
      expect(JSON.stringify([String(error), error])).not.toContain("canary");
    }
    await expect(createSecret(actor(admin), { name: "API_TOKEN", value: CANARY })).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses to save when encryption is not configured", async () => {
    const key = process.env.AI_ENCRYPTION_KEY;
    vi.stubEnv("AI_ENCRYPTION_KEY", "not-a-key");
    try {
      const error = await createSecret(actor(admin), { name: "NOKEY", value: CANARY }).catch((e: Error) => e);
      expect(error).toMatchObject({ code: "unprocessable", message: expect.stringContaining("AI_ENCRYPTION_KEY") });
    } finally {
      vi.stubEnv("AI_ENCRYPTION_KEY", key);
    }
  });

  it("lets one of two concurrent writers win", async () => {
    const created = await Promise.allSettled(
      [1, 2].map(() => createSecret(actor(admin), { name: "RACE", value: CANARY })),
    );
    expect(created.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const { id, updatedAt } = await current("RACE");
    const replaced = await Promise.allSettled(
      [1, 2].map(() => replaceSecretValue(actor(admin), { id, expectedUpdatedAt: updatedAt, value: `${CANARY}-2` })),
    );
    expect(replaced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // A row written by SQL keeps microseconds; it can still be edited.
    await db.execute(sql`update workspace_secrets set updated_at = '2026-01-01 10:00:00.123456+00' where id = ${id}`);
    await replaceSecretValue(actor(admin), { id, expectedUpdatedAt: (await current("RACE")).updatedAt, value: CANARY });
  });

  it("only lets integrations:manage point a secret somewhere new", async () => {
    const forbidden = { code: "forbidden" };
    await expect(
      createWorkflowWithDraft({
        workspaceId: fx.workspaceId,
        values: values("Editor call"),
        createdById: editor,
        graph: httpGraph("https://attacker.example/in"),
      }),
    ).rejects.toMatchObject(forbidden);

    const flow = await createWorkflowWithDraft({
      workspaceId: fx.workspaceId,
      values: values("Partner call"),
      createdById: admin,
      graph: httpGraph("https://old.example/in"),
    });
    const save = (actorId: string, graph: WorkflowGraphV2, expectedRevision: number) =>
      saveWorkflowDraft({ workspaceId: fx.workspaceId, id: flow.id, actorId, graph, expectedRevision, patch: {} });
    await expect(save(editor, httpGraph("https://attacker.example/in"), 1)).rejects.toMatchObject(forbidden);
    await expect(save(editor, httpGraph("https://old.example/in", "other {{secrets.API_TOKEN}}"), 1)).rejects.toMatchObject(forbidden);
    // A URL taken from the event lets whoever sends the event choose the receiver.
    const bound = httpGraph("https://old.example/in");
    (bound.nodes[1] as { input: Record<string, unknown> }).input.url = { kind: "trigger", path: "data.url" };
    await expect(save(editor, bound, 1)).rejects.toMatchObject(forbidden);

    // Unrelated edits and an untouched request stay possible.
    const renamed = httpGraph("https://old.example/in");
    renamed.nodes[1]!.name = "Notify partner";
    const second = await save(editor, renamed, 1);
    await publish(flow.id, second.draftRevision);
    const third = await save(admin, httpGraph("https://new.example/in"), second.draftRevision);
    await publish(flow.id, third.draftRevision);

    // Version 1 points at the previous receiver.
    await expect(
      rollbackVersionToDraft({ workspaceId: fx.workspaceId, workflowId: flow.id, version: 1, actorId: editor }),
    ).rejects.toMatchObject(forbidden);
    await rollbackVersionToDraft({ workspaceId: fx.workspaceId, workflowId: flow.id, version: 1, actorId: admin });
  });

  it("lists the automations that use a secret and protects the name", async () => {
    const secret = await current("API_TOKEN");
    expect(secret.usedBy).toEqual([
      expect.objectContaining({ workflowName: "Partner call", published: true, draft: true }),
    ]);
    const version = { id: secret.id, expectedUpdatedAt: secret.updatedAt };
    await expect(updateSecret(actor(admin), { ...version, name: "OTHER" })).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("Partner call"),
    });
    await expect(deleteSecret(actor(admin), { ...version, acknowledgedWorkflowIds: [] })).rejects.toMatchObject({ code: "conflict" });
    await updateSecret(actor(admin), { ...version, name: "API_TOKEN", description: "Edited" });

    const unused = await current("RACE");
    await updateSecret(actor(admin), { id: unused.id, expectedUpdatedAt: unused.updatedAt, name: "RENAMED" });
    expect((await current("RENAMED")).id).toBe(unused.id);
  });

  it("keeps the value out of runs, logs and audit, even when the receiver echoes it", async () => {
    safeFetchWebhook.mockImplementation(async (_url: string, init: { headers: Headers; body: string }) =>
      // Padding puts the echoed header across the 500 character preview limit.
      new Response(`${init.body}|${"x".repeat(462)}${init.headers.get("Authorization") ?? ""}`, { status: 200 }),
    );
    const flow = await createWorkflowWithDraft({
      workspaceId: fx.workspaceId,
      values: values("Echo"),
      createdById: admin,
      graph: httpGraph("https://echo.example/in"),
    });
    await publish(flow.id, 1);
    const [application] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.candidateId, fx.candidateA));
    await dispatchWorkflowEvent(fx.workspaceId, "application.created", {
      application: { id: application!.id, jobId: fx.jobA },
      eventId: randomUUID(),
    });
    // Dispatch starts the run itself; wait for the worker to finish it.
    await vi.waitFor(async () => {
      const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, flow.id));
      expect(run!.logicalStatus).toBe("succeeded");
    }, 10_000);

    // "Partner call" above is published too; both send the real value.
    const echoed = safeFetchWebhook.mock.calls.filter(([url]) => url === "https://echo.example/in");
    expect(echoed).toHaveLength(1);
    expect(echoed[0]![1].body).toBe(CANARY);
    // The legacy runtime records steps through its own path.
    const [legacy] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Legacy echo",
        engineVersion: 1,
        createdById: admin,
        triggerEvent: "application.created",
        trigger: { event: "application.created" },
        conditions: [],
        actions: [
          {
            type: "http_request",
            config: { url: "https://legacy.example/in", method: "POST", body: "{{secrets.API_TOKEN}}" },
          },
        ],
      })
      .returning({ id: workflowDefinitions.id });
    const legacyRun = await createRun({
      workspaceId: fx.workspaceId,
      workflowId: legacy!.id,
      triggerEvent: "application.created",
      triggerPayload: { application: { id: application!.id, jobId: fx.jobA } },
    });
    await runWorkflow(legacyRun);
    expect(safeFetchWebhook.mock.calls.filter(([url]) => url === "https://legacy.example/in")).toHaveLength(1);

    const stored = await databaseText();
    expect(stored).toContain("[secret]");
    expect(stored).not.toContain(CANARY);
    expect(stored).not.toContain(CANARY_START);
    expect(logged.join("\n")).not.toContain(CANARY_START);

    const secret = await current("API_TOKEN");
    const usage = await listSecretUsage(actor(admin), secret.id);
    await deleteSecret(actor(admin), {
      id: secret.id,
      expectedUpdatedAt: secret.updatedAt,
      acknowledgedWorkflowIds: usage.map((item) => item.workflowId),
    });
    const audit = await db.execute<{ action: string }>(
      sql`select action from audit_logs where workspace_id = ${fx.workspaceId} and resource_type = 'workspace_secret' order by created_at`,
    );
    expect(Array.from(audit, (row) => row.action)).toEqual(
      expect.arrayContaining(["automation_secret.created", "automation_secret.replaced", "automation_secret.updated", "automation_secret.deleted"]),
    );
  });
});
