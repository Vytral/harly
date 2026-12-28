/**
 * Self-scheduling over REST, MCP, automations and webhooks: who may do what,
 * what leaves the product, and that the booking link never does.
 */
import { randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { generateApiKey } from "@harly/api";
import {
  apiIdempotencyKeys,
  apiKeys,
  auditLogs,
  customRoles,
  db,
  domainEventOutbox,
  interviewInvitations,
  interviews,
  webhookDeliveries,
  webhookEndpoints,
  workflowRuns,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
// Runs queued by dispatch are picked up here, never in the background.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: async () => ({ messageId: "<m@example.test>", from: "Team <team@example.test>", text: "" }),
}));

import * as slotsRoute from "@/app/api/v1/interview-slots/route";
import * as invitationsRoute from "@/app/api/v1/interview-invitations/route";
import * as invitationRoute from "@/app/api/v1/interview-invitations/[id]/route";
import * as extendRoute from "@/app/api/v1/interview-invitations/[id]/extend/route";
import * as resendRoute from "@/app/api/v1/interview-invitations/[id]/resend/route";
import * as revokeRoute from "@/app/api/v1/interview-invitations/[id]/revoke/route";
import * as templatesRoute from "@/app/api/v1/interview-templates/route";
import * as templateRoute from "@/app/api/v1/interview-templates/[id]/route";
import { dispatchWorkflowEventsFromOutbox } from "@/features/automations/dispatch";
import { loadConditionContext } from "@/features/automations/conditions";
import { actionStep, linearGraph, publishedWorkflow } from "@/features/automations/explain/testing.fixtures";
import { transitionApplications } from "@/features/applications/transitions";
import { interviewTools } from "@/lib/mcp/tools/iod/interview-tools";
import { allowAllActor } from "@/test-support/transition-actor";

import { bookInvitation } from "./booking";
import { cancelBooking, moveBooking } from "./changes";
import { sendNoTimesNote } from "./public";
import { invitationToken } from "./token";
import { expireInvitations } from "./upkeep";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("self-scheduling over the API", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let interviewer: string;
  let limitedUser: string;
  let key: string;
  let readKey: string;
  let limitedKey: string;
  let foreignKey: string;
  let templateId: string;

  async function mint(workspaceId: string, createdById: string, scopes: string[]) {
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId,
      name: "scheduling test",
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

  const call = async (
    handler: (request: Request, context?: unknown) => Promise<Response>,
    as: string,
    path: string,
    init: { method?: string; body?: unknown; params?: Record<string, string>; idempotency?: string } = {},
  ) => {
    const response = await handler(
      new Request(`https://example.test${path}`, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${as}`,
          "content-type": "application/json",
          ...(init.idempotency ? { "idempotency-key": init.idempotency } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
      { params: Promise.resolve(init.params ?? {}) },
    );
    return { status: response.status, body: (await response.json()) as { data?: any; meta?: any; error?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  const application = async () => (await fx.addApplication({ stageId: fx.stages.interview!.id })).applicationId;
  const create = (applicationId: string, extra: Record<string, unknown> = {}, as = key, idempotency?: string) =>
    call(invitationsRoute.POST, as, "/api/v1/interview-invitations", {
      method: "POST",
      body: { applicationId, templateId, sendEmail: false, ...extra },
      idempotency,
    });
  const on = (
    route: { POST: (request: Request, context?: unknown) => Promise<Response> },
    id: string,
    action: string,
    body?: unknown,
    as = key,
  ) => call(route.POST, as, `/api/v1/interview-invitations/${id}/${action}`, { method: "POST", body, params: { id } });
  const row = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  /** The secret part of a link, which must be found nowhere but in a response. */
  const signature = async (id: string) => invitationToken(id, (await row(id)).tokenVersion).split(".")[1]!;
  const bookFirst = async (id: string) => {
    const slots = await call(slotsRoute.POST, key, "/api/v1/interview-slots", {
      method: "POST",
      body: { applicationId: (await row(id)).applicationId, templateId },
    });
    const startsAt = slots.body.data.slots[0] as string;
    const outcome = await bookInvitation({
      invitationId: id,
      tokenVersion: (await row(id)).tokenVersion,
      startsAt: new Date(startsAt),
      timeZone: "Europe/Madrid",
    });
    expect(outcome.status).toBe("booked");
    return startsAt;
  };

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "scheduling-test-secret-long-enough");
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    interviewer = await fx.addMember();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "elsewhere",
      name: "Elsewhere",
      permissions: ["interviews:manage", "interviews:feedback", "candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    limitedUser = await fx.addMember({ role: "elsewhere" });
    key = await mint(fx.workspaceId, fx.userId, ["interviews:read", "interviews:write"]);
    readKey = await mint(fx.workspaceId, fx.userId, ["interviews:read"]);
    limitedKey = await mint(fx.workspaceId, limitedUser, ["interviews:read", "interviews:write"]);
    foreignKey = await mint(other.workspaceId, other.userId, ["interviews:read", "interviews:write"]);
    await db.insert(webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.invalid/harly",
      secretCiphertext: "x",
      secretIv: "x",
      secretTag: "x",
      events: [
        "interview_invitation.created",
        "interview_invitation.booked",
        "interview_invitation.expired",
        "interview_invitation.times_needed",
      ],
    });
    const template = await call(templatesRoute.POST, key, "/api/v1/interview-templates", {
      method: "POST",
      body: {
        name: "API interview",
        rules: { v: 1, type: "technical", mode: "video", durationMins: 30, minNoticeMins: 60, changeCutoffMins: 0, horizonDays: 14, groups: [{ mode: "all", userIds: [interviewer] }] },
      },
    });
    expect(template.status).toBe(201);
    templateId = template.body.data.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const fixture of [fx, other]) {
      if (!fixture) continue;
      await db.delete(workflowRuns).where(eq(workflowRuns.workspaceId, fixture.workspaceId));
      await fixture.cleanup();
    }
  });

  it("creates once, shows the link only to who may manage, and keeps it nowhere", async () => {
    const applicationId = await application();
    const first = await create(applicationId, {}, key, "create-once");
    expect(first.status).toBe(201);
    const { id, bookingUrl } = first.body.data;
    const secret = await signature(id);
    expect(bookingUrl).toContain(secret);

    const replay = await create(applicationId, {}, key, "create-once");
    expect(replay.status).toBe(201);
    expect(replay.body.data).toMatchObject({ id, bookingUrl: null });
    const again = await create(applicationId);
    expect([again.status, again.body.data.id]).toEqual([200, id]);

    const read = await call(invitationRoute.GET, readKey, `/api/v1/interview-invitations/${id}`, { params: { id } });
    expect([read.status, read.body.data.bookingUrl]).toEqual([200, null]);
    expect((await create(await application(), {}, readKey)).status).toBe(403);

    for (const table of [apiIdempotencyKeys, auditLogs, domainEventOutbox, webhookDeliveries]) {
      expect(JSON.stringify(await db.select().from(table as typeof auditLogs))).not.toContain(secret);
    }
  });

  it("answers another workspace and a narrower role with not found", async () => {
    const { body } = await create(await application());
    const id = body.data.id as string;
    for (const stranger of [foreignKey, limitedKey]) {
      const get = await call(invitationRoute.GET, stranger, `/api/v1/interview-invitations/${id}`, { params: { id } });
      expect(get.status).toBe(404);
      for (const [route, action] of [[revokeRoute, "revoke"], [resendRoute, "resend"], [extendRoute, "extend"]] as const) {
        expect((await on(route, id, action, undefined, stranger)).status).toBe(404);
      }
      const list = await call(invitationsRoute.GET, stranger, "/api/v1/interview-invitations");
      expect(list.body.data).toEqual([]);
      expect((await create(await application(), {}, stranger)).status).toBe(404);
    }
    expect((await row(id)).status).toBe("open");
  });

  it("lists by page and filter, resends, extends and revokes", async () => {
    const applicationId = await application();
    const { body } = await create(applicationId);
    const id = body.data.id as string;
    const list = (query: string) => call(invitationsRoute.GET, key, `/api/v1/interview-invitations${query}`);
    const first = await list("?limit=1");
    expect(first.body.data.map((item: { id: string }) => item.id)).toEqual([id]);
    const second = await list(`?limit=1&cursor=${first.body.meta.pagination.nextCursor}`);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.data[0].id).not.toBe(id);
    expect((await list(`?applicationId=${applicationId}&status=open`)).body.data).toHaveLength(1);
    expect((await list(`?applicationId=${applicationId}&status=revoked`)).body.data).toEqual([]);

    expect((await on(resendRoute, id, "resend")).status).toBe(200);
    const before = (await row(id)).expiresAt;
    const extended = await on(extendRoute, id, "extend", { expiryDays: 40 });
    expect(extended.status).toBe(200);
    expect((await row(id)).expiresAt.getTime()).toBeGreaterThan(before.getTime());
    expect(extended.body.data.rules.expiryDays).toBe(40);

    const revoked = await on(revokeRoute, id, "revoke");
    expect([revoked.status, revoked.body.data.state, revoked.body.data.bookingUrl]).toEqual([200, "revoked", null]);
    expect((await on(resendRoute, id, "resend")).status).toBe(409);
  });

  it("changes a type and offers only held times", async () => {
    const renamed = await call(templateRoute.PATCH, key, `/api/v1/interview-templates/${templateId}`, {
      method: "PATCH",
      body: { publicName: "Technical call" },
      params: { id: templateId },
    });
    expect(renamed.body.data).toMatchObject({ name: "API interview", publicName: "Technical call" });
    const listed = await call(templatesRoute.GET, key, "/api/v1/interview-templates");
    expect(listed.body.data.map((item: { id: string }) => item.id)).toContain(templateId);
    const applicationId = await application();
    const slots = await call(slotsRoute.POST, key, "/api/v1/interview-slots", {
      method: "POST",
      body: { applicationId, templateId, to: new Date(Date.now() + 7 * DAY).toISOString() },
    });
    const offered = slots.body.data.slots.slice(0, 2);
    expect(offered).toHaveLength(2);
    expect(JSON.stringify(slots.body.data)).not.toContain("Interviewer");
    const held = await create(applicationId, { offeredSlots: offered, holdSlots: true });
    expect(held.body.data).toMatchObject({ offeredSlots: offered, holdsTimes: true });
  });

  it("sends webhooks for what happens to an invitation, without names or link", async () => {
    await db.delete(webhookDeliveries).where(eq(webhookDeliveries.workspaceId, fx.workspaceId));
    const booked = (await create(await application())).body.data;
    await bookFirst(booked.id);
    const asking = (await create(await application())).body.data;
    await sendNoTimesNote(invitationToken(asking.id, (await row(asking.id)).tokenVersion), "Only evenings, please");
    const lapsing = (await create(await application())).body.data;
    await db.update(interviewInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(interviewInvitations.id, lapsing.id));
    await expireInvitations({ only: { workspaceId: fx.workspaceId } });

    const sent = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.workspaceId, fx.workspaceId));
    expect(new Set(sent.map((delivery) => delivery.event))).toEqual(
      new Set([
        "interview_invitation.created",
        "interview_invitation.booked",
        "interview_invitation.times_needed",
        "interview_invitation.expired",
      ]),
    );
    const text = JSON.stringify(sent.map((delivery) => delivery.payload));
    for (const secret of ["Only evenings", "@example.test", "Fixture", await signature(booked.id), await signature(asking.id)]) {
      expect(text).not.toContain(secret);
    }
  });

  it("starts automations for a booking and for the candidate's own changes", async () => {
    const flows = {
      booked: await publishedWorkflow(fx.workspaceId, fx.userId, linearGraph("interview_invitation.booked", [actionStep("add_tag", { label: "booked" })])),
      moved: await publishedWorkflow(fx.workspaceId, fx.userId, linearGraph("interview.rescheduled", [actionStep("add_tag", { label: "moved" })])),
      canceled: await publishedWorkflow(fx.workspaceId, fx.userId, linearGraph("interview.canceled", [actionStep("add_tag", { label: "canceled" })])),
    };
    const applicationId = await application();
    const context = () => loadConditionContext({ workspaceId: fx.workspaceId, applicationId, payload: {} } as never);
    const { id } = (await create(applicationId)).body.data;
    expect((await context()).application?.hasOpenInvitation).toBe(true);
    await bookFirst(id);
    expect((await context()).application?.hasOpenInvitation).toBe(false);

    const invitation = await row(id);
    const later = await call(slotsRoute.POST, key, "/api/v1/interview-slots", { method: "POST", body: { applicationId, templateId } });
    const startsAt = async () =>
      (await db.select({ at: interviews.scheduledAt }).from(interviews).where(eq(interviews.id, invitation.interviewId!)))[0]!.at;
    const seen = async () => ({
      invitationId: id,
      tokenVersion: invitation.tokenVersion,
      interviewId: invitation.interviewId!,
      from: await startsAt(),
    });
    const moved = await moveBooking({
      ...(await seen()),
      to: new Date(later.body.data.slots[5]),
      timeZone: "Europe/Madrid",
      reason: null,
    });
    expect(moved.status).toBe("moved");
    expect((await cancelBooking({ ...(await seen()), reason: null })).status).toBe("cancelled");

    await dispatchWorkflowEventsFromOutbox();
    for (const [name, workflowId] of Object.entries(flows)) {
      await vi.waitFor(async () => {
        const runs = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId));
        expect(runs.length, name).toBeGreaterThan(0);
      });
    }
  });

  it("offers nothing while a rejection is held", async () => {
    const applicationId = await application();
    const { id } = (await create(applicationId)).body.data;
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
    } as never);
    expect((await create(applicationId)).status).toBe(422);
    expect((await on(extendRoute, id, "extend")).status).toBe(422);
    expect((await on(resendRoute, id, "resend")).status).toBe(422);
    const [revoked] = await db
      .select()
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.eventName, "interview_invitation.revoked")))
      .orderBy(desc(domainEventOutbox.id))
      .limit(1);
    const deliveries = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.event, "interview_invitation.revoked"));
    expect(deliveries).toEqual([]);
    expect(revoked).toBeDefined();
  });

  it("gives an assistant the same actions, never the link", async () => {
    const tool = (name: string) => interviewTools.find((entry) => entry.name === name)!;
    const ctx = { workspaceId: fx.workspaceId, userId: fx.userId, clientName: "test", requestId: randomUUID(), appOrigin: "https://app.example.test" };
    const run = (name: string, input: object) => tool(name).run(tool(name).input.parse(input) as never, ctx);
    const applicationId = await application();
    const invited = (await run("interviews_invite_to_book", { applicationId, templateId, sendEmail: false })) as { invitationId: string };
    const listed = await run("interview_invitations_list", { applicationId });
    const types = await run("interview_templates_list", {});
    const revoked = await run("interview_invitations_revoke", { invitationId: invited.invitationId });
    const said = JSON.stringify([invited, listed, types, revoked]);
    expect(said).not.toContain(await signature(invited.invitationId));
    expect(said).not.toContain("/schedule/");
    expect(revoked).toMatchObject({ state: "revoked" });
    await expect(tool("interview_invitations_list").run({} as never, { ...ctx, userId: interviewer })).rejects.toMatchObject({ code: "forbidden" });
  });
});
