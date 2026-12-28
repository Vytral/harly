/**
 * The recruiter side over REST and MCP: the same lists as on screen for the
 * member behind the key, and what each parameter asks of the key.
 */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  applications,
  candidateNotes,
  candidates,
  candidateTags,
  customRoles,
  db,
  hiringDecisions,
  interviewFeedbackRequests,
  tasks,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async () => ({ messageId: `<${Math.random()}@example.test>`, from: "Team <team@example.test>", text: "" });
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async () => ({ send }),
  };
});

import * as decisionsRoute from "@/app/api/v1/applications/[id]/decisions/route";
import * as applicationsRoute from "@/app/api/v1/applications/route";
import * as candidatesRoute from "@/app/api/v1/candidates/route";
import * as remindRoute from "@/app/api/v1/feedback-requests/[id]/remind/route";
import * as feedbackRoute from "@/app/api/v1/feedback-requests/route";
import * as tasksRoute from "@/app/api/v1/tasks/route";
import { runAsMcpActor } from "@/lib/mcp/actor";
import { MCP_TOOLS } from "@/lib/mcp/tools";

const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY);
const ALL = [
  "candidates:read",
  "applications:read",
  "tasks:read",
  "tasks:write",
  "pool:read",
  "notes:read",
  "tags:read",
  "scorecards:read",
];

describe.skipIf(!runPipelineIntegration)("recruiter lists over the API", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let reviewer: string;
  let narrow: string;
  let key: string;
  let thinKey: string;
  let narrowKey: string;
  let foreignKey: string;
  let zoe: { applicationId: string; candidateId: string };
  let request: string;
  const marker = `zebra-${randomUUID().slice(0, 8)}`;

  async function mint(workspaceId: string, createdById: string, scopes: string[]) {
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId,
      name: "recruiter test",
      type: "secret",
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes,
      createdById,
    });
    return generated.raw;
  }

  async function call(
    handler: (request: Request, context?: unknown) => Promise<Response>,
    as: string,
    path: string,
    init: { method?: string; params?: Record<string, string> } = {},
  ) {
    const response = await handler(
      new Request(`https://example.test/api/v1${path}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${as}` },
      }),
      { params: Promise.resolve(init.params ?? {}) },
    );
    return { status: response.status, body: (await response.json()) as { data?: any; meta?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const ids = async (query: string, as = key) => {
    const { status, body } = await call(candidatesRoute.GET, as, `/candidates${query}`);
    expect(status, query).toBe(200);
    return (body.data as { id: string }[]).map((row) => row.id);
  };

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "recruiter-test-secret-long-enough");
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    reviewer = await fx.addMember({ role: "admin" });
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "elsewhere",
      name: "Elsewhere",
      permissions: ["candidates:view", "tasks:read", "tasks:write", "interviews:manage"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    narrow = await fx.addMember({ role: "elsewhere" });
    key = await mint(fx.workspaceId, fx.userId, ALL);
    thinKey = await mint(fx.workspaceId, fx.userId, ["candidates:read"]);
    narrowKey = await mint(fx.workspaceId, narrow, ALL);
    foreignKey = await mint(other.workspaceId, other.userId, ALL);

    zoe = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.update(candidates).set({ lastName: "000000" }).where(eq(candidates.id, zoe.candidateId));
    await db.update(applications).set({ ownerId: fx.userId }).where(eq(applications.id, zoe.applicationId));
    await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId: zoe.candidateId, label: "Priority" });
    await db.insert(candidateNotes).values({
      workspaceId: fx.workspaceId,
      candidateId: zoe.candidateId,
      authorId: fx.userId,
      body: `Asked about ${marker}`,
    });
    await db.insert(tasks).values([
      {
        workspaceId: fx.workspaceId,
        kind: "follow_up",
        title: "Call back",
        ownerId: fx.userId,
        createdById: fx.userId,
        candidateId: zoe.candidateId,
        applicationId: zoe.applicationId,
        jobId: fx.jobId,
        dueDate: day(-2),
      },
      { workspaceId: fx.workspaceId, title: "Later", ownerId: fx.userId, createdById: fx.userId, dueDate: day(20) },
    ]);
    [{ id: request } = { id: "" }] = await db
      .insert(interviewFeedbackRequests)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: zoe.applicationId,
        userId: reviewer,
        requestedById: fx.userId,
        dueAt: day(-1),
        note: "Please look",
      })
      .returning({ id: interviewFeedbackRequests.id });
    await db.insert(hiringDecisions).values({
      workspaceId: fx.workspaceId,
      applicationId: zoe.applicationId,
      outcome: "hold",
      rationale: "Waiting for the second round",
      decidedById: fx.userId,
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const fixture of [fx, other]) await fixture?.cleanup();
  });

  it("filters candidates as the directory does, leaving the default list alone", async () => {
    const all = await ids("");
    expect(all).toHaveLength(2);
    expect(all[0]).toBe(zoe.candidateId); // newest first, as before
    expect(await ids(`?owner=me`)).toEqual([zoe.candidateId]);
    expect(await ids(`?owner=none`)).toEqual([fx.candidateId]);
    expect(await ids(`?stageKind=applied&stageKind=offer`)).toEqual([zoe.candidateId]);
    expect((await ids(`?stageKind=applied&stageKind=interview`)).sort()).toEqual([...all].sort());
    expect(await ids(`?followUp=due`)).toEqual([zoe.candidateId]);
    expect(await ids(`?search=${marker}`)).toEqual([zoe.candidateId]);
    expect(await ids(`?q=${marker}`)).toEqual([]);
    expect(await ids(`?tag=priority`)).toEqual([zoe.candidateId]);
    expect(await ids(`?tagMode=all&tag=Priority&tag=Missing`)).toEqual([]);
    expect(await ids(`?tagMode=any&tag=Priority&tag=Missing`)).toEqual([zoe.candidateId]);
    expect((await call(candidatesRoute.GET, key, "/candidates?stageKind=nope")).status).toBe(422);
    expect(await ids(`?owner=me`, narrowKey)).toEqual([]);
    expect(await ids("", foreignKey)).not.toContain(zoe.candidateId);
  });

  it("asks of the key what each filter would tell", async () => {
    for (const query of ["?owner=me", "?followUp=due", "?inPool=true", `?search=${marker}`, "?tagMode=any&tag=Priority"]) {
      expect((await call(candidatesRoute.GET, thinKey, `/candidates${query}`)).status, query).toBe(403);
    }
    expect((await call(candidatesRoute.GET, thinKey, "/candidates?skill=go&sort=name")).status).toBe(200);
    // Follow-ups are tasks: reading applications is not enough to ask about them.
    const reads = await mint(fx.workspaceId, fx.userId, ["candidates:read", "applications:read"]);
    expect((await call(candidatesRoute.GET, reads, "/candidates?followUp=due")).status).toBe(403);
    expect((await call(candidatesRoute.GET, reads, "/candidates?owner=me")).status).toBe(200);
  });

  it("sorts on request, page by page", async () => {
    const first = await call(candidatesRoute.GET, key, "/candidates?sort=name&limit=1");
    expect(first.body.data.map((row: { id: string }) => row.id)).toEqual([zoe.candidateId]);
    const cursor = first.body.meta.pagination.nextCursor as string;
    expect(await ids(`?sort=name&limit=1&cursor=${cursor}`)).toEqual([fx.candidateId]);
    const both = "/candidates?sort=name&updatedSince=2020-01-01T00:00:00Z";
    expect((await call(candidatesRoute.GET, key, both)).status).toBe(422);
  });

  it("filters applications by stage kind, owner and date", async () => {
    const list = async (query: string) =>
      ((await call(applicationsRoute.GET, key, `/applications${query}`)).body.data as { id: string }[]).map((row) => row.id);
    expect(await list("?stageKind=applied")).toEqual([zoe.applicationId]);
    expect(await list("?ownerId=me")).toEqual([zoe.applicationId]);
    expect(await list("?ownerId=none")).toEqual([fx.applicationId]);
    expect((await list("?ownerId=none&ownerId=me")).length).toBe(2);
    expect(await list(`?appliedAfter=${day(1).toISOString()}`)).toEqual([]);
    expect(await list("?appliedAfter=2020-01-01&stageKind=interview")).toEqual([fx.applicationId]);
  });

  it("filters tasks by kind and due day", async () => {
    const titles = async (query: string) =>
      ((await call(tasksRoute.GET, key, `/tasks${query}`)).body.data as { title: string }[]).map((row) => row.title).sort();
    expect(await titles("")).toEqual(["Call back", "Later"]);
    expect(await titles("?kind=follow_up")).toEqual(["Call back"]);
    expect(await titles("?kind=task")).toEqual(["Later"]);
    expect(await titles("?due=overdue")).toEqual(["Call back"]);
    expect(await titles("?due=overdue&due=due")).toEqual(["Call back", "Later"]);
  });

  it("lists outstanding feedback and reminds within its limits", async () => {
    const listed = await call(feedbackRoute.GET, key, "/feedback-requests?view=asked");
    expect(listed.body.data).toMatchObject([{ id: request, note: "Please look", remind: "ready" }]);
    expect(listed.body.data[0]).not.toHaveProperty("canCancel");
    expect((await call(feedbackRoute.GET, thinKey, "/feedback-requests")).status).toBe(403);
    expect((await call(feedbackRoute.GET, narrowKey, "/feedback-requests?view=all")).body.data).toEqual([]);
    const remind = (as: string) =>
      call(remindRoute.POST, as, `/feedback-requests/${request}/remind`, { method: "POST", params: { id: request } });
    expect((await remind(narrowKey)).status).toBe(404);
    expect((await remind(foreignKey)).status).toBe(404);
    const sent = await remind(key);
    expect([sent.status, sent.body]).toMatchObject([200, { data: { reminderCount: 1 } }]);
    expect((await remind(key)).status).toBe(409);
  });

  it("reads decisions, and withholds the reason as blind feedback does", async () => {
    const read = (as: string, id = zoe.applicationId) =>
      call(decisionsRoute.GET, as, `/applications/${id}/decisions`, { params: { id } });
    expect((await read(key)).body.data).toMatchObject([
      { outcome: "hold", rationale: "Waiting for the second round", rationaleHidden: false },
    ]);
    expect((await read(narrowKey)).status).toBe(404);
    expect((await read(foreignKey)).status).toBe(404);
    expect((await read(thinKey)).status).toBe(403);

    // The same member as a panelist who has not answered, in a strict workspace.
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, blindFeedbackEnabled: true, blindFeedbackStrict: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { blindFeedbackEnabled: true, blindFeedbackStrict: true } });
    const [own] = await db
      .insert(interviewFeedbackRequests)
      .values({ workspaceId: fx.workspaceId, applicationId: zoe.applicationId, userId: fx.userId, requestedById: reviewer, dueAt: day(1) })
      .returning({ id: interviewFeedbackRequests.id });
    expect((await read(key)).body.data).toMatchObject([{ rationale: null, rationaleHidden: true }]);
    await db.delete(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.id, own!.id));
    await db.update(workspaceSettings).set({ blindFeedbackEnabled: false, blindFeedbackStrict: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("gives an assistant the filters and the outstanding feedback within its grant", async () => {
    const run = (name: string, input: object, scopes: string[]) =>
      runAsMcpActor(
        {
          userId: fx.userId,
          workspaceId: fx.workspaceId,
          grantId: "g",
          clientId: "c",
          clientName: "test",
          requestId: randomUUID(),
          scopes,
        },
        async () => {
          const tool = MCP_TOOLS.find((entry) => entry.name === name)!;
          return tool.run(tool.input.parse(input) as never, {
            workspaceId: fx.workspaceId,
            userId: fx.userId,
            clientName: "test",
            requestId: randomUUID(),
            appOrigin: "https://app.example.test",
          }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        },
      );
    const found = await run("candidates_search", { ownerId: ["me"], stageKind: ["applied"] }, ["candidates:read"]);
    expect(found.candidates).toHaveLength(1);
    await expect(run("candidates_search", { followUp: "due" }, ["candidates:read"])).rejects.toMatchObject({ code: "forbidden" });
    const due = await run("candidates_search", { followUp: "due" }, ["candidates:read", "tasks:read"]);
    expect(due.total).toBe(1);

    const owed = await run("tasks_feedback_outstanding", { view: "asked" }, ["candidates:read", "tasks:read"]);
    expect(owed.requests).toMatchObject([{ requestId: request }]);
    await expect(run("tasks_feedback_outstanding", {}, ["tasks:read"])).rejects.toMatchObject({ code: "forbidden" });

    const query = { query: marker, deep: true };
    await expect(run("workspace_search", query, ["candidates:read"])).rejects.toMatchObject({ code: "forbidden" });
    const deep = await run("workspace_search", query, ["candidates:read", "notes:read", "tags:read"]);
    expect(deep.groups.candidates).toMatchObject([{ matchedIn: ["note"] }]);
    const shallow = await run("workspace_search", { query: marker }, ["candidates:read"]);
    expect(shallow.groups.candidates ?? []).toEqual([]);
  });
});
