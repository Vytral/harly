import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  auditLogs,
  customRoles,
  db,
  member,
  user,
  workflowDefinitions,
  workflowRuns,
} from "@harly/db";

import { createWorkflow } from "@/features/automations/data";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import * as ownerRoute from "./automations/[id]/owner/route";
import * as oneRoute from "./automations/[id]/route";
import * as runRoute from "./automations/[id]/runs/[runId]/route";
import * as runsRoute from "./automations/[id]/runs/route";
import * as duplicateRoute from "./automations/[id]/duplicate/route";
import * as exportRoute from "./automations/[id]/export/route";
import * as versionsRoute from "./automations/[id]/versions/route";
import * as compareRoute from "./automations/[id]/versions/compare/route";
import * as whyNotRoute from "./automations/[id]/why-not/route";
import * as dryRunRoute from "./automations/[id]/dry-run/route";
import * as importRoute from "./automations/import/route";
import * as listRoute from "./automations/route";
import * as ackRoute from "./automations/runs/acknowledge/route";
import * as allRunsRoute from "./automations/runs/route";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => "en" }));

const SCOPES = ["automations:read", "automations:write", "candidates:read", "tags:read", "scorecards:read", "offers:read", "jobs:read"];

describe.skipIf(!runPipelineIntegration)("automations over REST (database)", () => {
  let fx: PipelineFixture;
  const keys = {} as Record<"owner" | "builder" | "elsewhere" | "readOnly", string>;
  const users: string[] = [];
  let id: string;
  let runId: string;
  let candidateId: string;

  async function addMember(name: string, role: string) {
    const userId = `${name}-${fx.workspaceId}`;
    await db.insert(user).values({ id: userId, name, email: `${name}.${fx.workspaceId}@example.test`, emailVerified: true });
    await db.insert(member).values({ id: `m-${userId}`, organizationId: fx.workspaceId, userId, role, createdAt: new Date() });
    users.push(userId);
    return userId;
  }

  async function keyFor(userId: string, scopes = SCOPES) {
    const made = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId: fx.workspaceId,
      name: `key ${userId}`,
      type: "secret",
      environment: "test",
      prefix: made.prefix,
      last4: made.last4,
      hashedKey: made.hashedKey,
      scopes,
      createdById: userId,
    });
    return made.raw;
  }

  function call(
    route: { GET?: unknown; POST?: unknown },
    key: string,
    options: { path?: string; body?: unknown; params?: Record<string, string>; idempotencyKey?: string } = {},
  ) {
    const method = options.body === undefined ? "GET" : "POST";
    const handler = route[method] as (request: Request, context: unknown) => Promise<Response>;
    return handler(
      new Request(`https://example.test/api/v1/automations${options.path ?? ""}`, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      { params: Promise.resolve(options.params ?? {}) },
    );
  }
  const data = async (response: Response) => (await response.json()).data;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({ id: `m-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
    await db.insert(customRoles).values([
      { workspaceId: fx.workspaceId, key: "builder", name: "builder", permissions: ["automations:manage"] },
      { workspaceId: fx.workspaceId, key: "plain", name: "plain", permissions: [] },
      {
        workspaceId: fx.workspaceId,
        key: "elsewhere",
        name: "elsewhere",
        permissions: ["automations:manage", "candidates:view"],
        scope: { jobAccess: "all", departments: ["Nowhere"], regions: [] },
      },
    ]);
    keys.owner = await keyFor(fx.userId);
    keys.readOnly = await keyFor(fx.userId, ["automations:read"]);
    keys.builder = await keyFor(await addMember("builder", "builder"));
    keys.elsewhere = await keyFor(await addMember("elsewhere", "elsewhere"));

    const workflow = await createWorkflow({
      workspaceId: fx.workspaceId,
      createdById: fx.userId,
      values: {
        name: "Offer on apply",
        enabled: false,
        trigger: { event: "application.created" },
        conditions: [],
        actions: [{ type: "create_offer", config: { title: "Engineer", salaryAmount: "91234" }, continueOnError: false }],
      },
    });
    id = workflow.id;
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    candidateId = target.candidateId;
    const [run] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: id,
        triggerEvent: "application.created",
        triggerPayload: {},
        applicationId: target.applicationId,
        candidateId,
        status: "failed",
        logicalStatus: "failed",
        finishedAt: new Date(),
      })
      .returning();
    runId = run!.id;
  });
  afterAll(async () => {
    await fx?.cleanup();
    for (const userId of users) await db.delete(user).where(eq(user.id, userId));
  });

  it("lists with a cursor and needs the scope and the permission", async () => {
    await createWorkflow({
      workspaceId: fx.workspaceId,
      createdById: fx.userId,
      values: { name: "Second", enabled: false, trigger: { event: "application.created" }, conditions: [], actions: [] },
    });
    const first = await (await call(listRoute, keys.owner, { path: "?limit=1" })).json();
    expect(first.data).toMatchObject([{ name: "Second" }]);
    const next = await (await call(listRoute, keys.owner, { path: `?limit=1&cursor=${first.meta.pagination.nextCursor}` })).json();
    expect(next.data).toMatchObject([{ id }]);
    expect(next.meta.pagination).toMatchObject({ hasMore: false, nextCursor: null });
    // A read key cannot write.
    expect((await call(duplicateRoute, keys.readOnly, { params: { id }, body: {} })).status).toBe(403);
    await db.update(member).set({ role: "plain" }).where(eq(member.userId, users[0]!));
    expect((await call(listRoute, keys.builder)).status).toBe(403);
    await db.update(member).set({ role: "builder" }).where(eq(member.userId, users[0]!));
  });

  it("gives offer terms only to who manages offers", async () => {
    const mine = await data(await call(oneRoute, keys.owner, { params: { id } }));
    expect(JSON.stringify(mine.graph)).toContain("91234");
    expect(mine.withheld).toBe(false);
    for (const [route, path] of [
      [oneRoute, ""],
      [exportRoute, ""],
      [compareRoute, "?from=draft&to=draft"],
    ] as const) {
      const response = await call(route, keys.builder, { params: { id }, path });
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("91234");
    }
    expect((await call(versionsRoute, keys.builder, { params: { id } })).status).toBe(200);
  });

  it("shows runs and their steps, without the person for a key that cannot see them", async () => {
    const run = await data(await call(runRoute, keys.owner, { params: { id, runId } }));
    expect(run).toMatchObject({ id: runId, state: "failed", subject: { kind: "record" } });
    const blind = await data(await call(runRoute, keys.elsewhere, { params: { id, runId } }));
    expect(blind.subject).toMatchObject({ kind: "restricted" });
    expect((await data(await call(runsRoute, keys.owner, { params: { id } })))).toMatchObject([{ id: runId }]);
    // A run of another automation is not found under this one.
    expect((await call(runRoute, keys.owner, { params: { id: randomUUID(), runId } })).status).toBe(404);
  });

  it("answers about a candidate only to a key whose member can open them", async () => {
    for (const request of [
      () => call(whyNotRoute, keys.elsewhere, { params: { id }, path: `?candidateId=${candidateId}` }),
      () => call(runsRoute, keys.elsewhere, { params: { id }, path: `?candidateId=${candidateId}` }),
      () => call(dryRunRoute, keys.elsewhere, { params: { id }, body: { subject: { kind: "candidate", candidateId } } }),
    ]) {
      expect((await request()).status).toBe(404);
    }
    expect((await call(whyNotRoute, keys.owner, { params: { id }, path: `?candidateId=${candidateId}` })).status).toBe(200);
    const tested = await call(dryRunRoute, keys.owner, { params: { id }, body: { subject: { kind: "candidate", candidateId } } });
    expect(tested.status).toBe(200);
  });

  it("imports and duplicates as drafts that run as the key's member, once per idempotency key", async () => {
    const file = await data(await call(exportRoute, keys.owner, { params: { id } }));
    const preview = await call(importRoute, keys.builder, { body: { content: file.content, preview: true } });
    expect(preview.status).toBe(200);
    const once = { body: { content: file.content }, idempotencyKey: randomUUID() };
    const [first, again] = [await call(importRoute, keys.builder, once), await call(importRoute, keys.builder, once)];
    expect([first.status, again.status]).toEqual([201, 201]);
    const made = await data(first);
    expect((await data(again)).id).toBe(made.id);
    const copy = await data(await call(duplicateRoute, keys.builder, { params: { id }, body: {} }));
    for (const created of [made.id, copy.id]) {
      const [row] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, created));
      expect(row).toMatchObject({ status: "draft", enabled: false, createdById: users[0], publishedAt: null });
    }
  });

  it("cannot borrow another member's powers, and records what it did", async () => {
    // Its creator cannot create offers, so neither take it over nor give it away.
    const refused = await call(ownerRoute, keys.builder, { params: { id }, body: { userId: fx.userId } });
    expect(refused.status).toBe(403);
    expect((await call(ackRoute, keys.owner, { body: { runIds: [runId] } })).status).toBe(200);
    expect(await data(await call(allRunsRoute, keys.owner, { path: "?attention=true" }))).toEqual([]);
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "automation.runs.acknowledged")));
    expect(entry).toMatchObject({ actorId: fx.userId, metadata: { via: "api" } });
  });
});
