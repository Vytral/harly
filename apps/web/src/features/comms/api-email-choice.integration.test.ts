/**
 * The candidate email as REST and MCP take and answer it: every rule, every
 * choice, every operation that changes an application.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

import { generateApiKey, success } from "@harly/api";
import {
  activityEvents,
  apiKeys,
  applications,
  auditLogs,
  candidates,
  customRoles,
  db,
  emailOutbox,
  jobs,
  jobStages,
  member,
  offers,
  poolEntries,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
const session = () => ({
  organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
  user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture" },
  role: "owner",
  roleKey: "owner",
});

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks/emit")>()),
  emitWebhookEvent: vi.fn(async () => undefined),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: vi.fn(async () => ({ id: "synthetic" })),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session(),
  getWorkspaceContextOrNull: async () => session(),
}));
vi.mock("@/features/workspaces/permissions-server", async () => {
  const { PERMISSIONS, unrestrictedRoleScope } = await import("@/features/workspaces/permissions");
  const allow = async () => session();
  return {
    requirePermission: allow,
    requireJobPermission: allow,
    requireApplicationPermission: allow,
    requireCandidatePermission: allow,
    requireOfferPermission: allow,
    requireInterviewPermission: allow,
    getActorPermissions: async () => [...PERMISSIONS],
    getRolePolicy: async () => ({ permissions: [...PERMISSIONS], scope: unrestrictedRoleScope() }),
  };
});
vi.mock("@/features/pipeline/session-actor", () => ({
  sessionTransitionActor: async () => allowAllActor(ctx.userId),
}));

import * as cancelRoute from "@/app/api/v1/applications/[id]/candidate-email/cancel/route";
import * as hireRoute from "@/app/api/v1/applications/[id]/hire/route";
import * as moveRoute from "@/app/api/v1/applications/[id]/move/route";
import * as rejectRoute from "@/app/api/v1/applications/[id]/reject/route";
import * as bulkRoute from "@/app/api/v1/applications/bulk/route";
import * as applicationsRoute from "@/app/api/v1/applications/route";
import * as jobPolicyRoute from "@/app/api/v1/jobs/[id]/email-policy/route";
import * as stagePolicyRoute from "@/app/api/v1/jobs/[id]/stages/[stageId]/email-policy/route";
import * as archiveRoute from "@/app/api/v1/jobs/[id]/stages/[stageId]/archive/route";
import * as offerDecisionRoute from "@/app/api/v1/offers/[id]/decision/route";
import * as assignRoute from "@/app/api/v1/pool-entries/[id]/assign/route";
import {
  getApplicationForApi,
  rejectApplicationForApi,
  serializeApplication,
} from "@/features/applications/service";
import { transitionApplications } from "@/features/applications/transitions";
import { candidatesTools } from "@/lib/mcp/tools/candidates";
import { jobsTools } from "@/lib/mcp/tools/jobs";

type Mode = "legacy" | "ask" | "automatic" | "never";
const MODES: Mode[] = ["legacy", "ask", "automatic", "never"];
const CHOICES = [undefined, "policy", true, false] as const;

const SCOPES = [
  "jobs:read",
  "jobs:write",
  "stages:write",
  "applications:read",
  "applications:write",
  "applications:reject",
  "applications:hire",
  "offers:write",
  "offers:decide",
  "pool:write",
];

describe.skipIf(!runPipelineIntegration)("candidate email choice over REST and MCP", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let key = "";

  async function mintKey(workspaceId: string, createdById: string, scopes = SCOPES) {
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId,
      name: "email choice",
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

  const join = (workspaceId: string, userId: string, role: string) =>
    db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: workspaceId,
      userId,
      role,
      createdAt: new Date(),
    });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await join(fx.workspaceId, fx.userId, "owner");
    await join(other.workspaceId, other.userId, "owner");
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    key = await mintKey(fx.workspaceId, fx.userId);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  async function setMode(mode: Mode, extra: Record<string, unknown> = {}) {
    const set = {
      stageEmailPolicy: mode === "legacy" ? null : mode,
      stageEmailDelayMinutes: null,
      portalShowApplicationStatus: true,
      ...extra,
    };
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, ...set })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });
  }

  beforeEach(() => setMode("legacy"));

  type Handler = (request: Request, context?: unknown) => Promise<Response>;

  async function call(
    handler: Handler,
    input: {
      path: string;
      params?: Record<string, string>;
      body?: unknown;
      method?: string;
      as?: string;
      idempotencyKey?: string;
    },
  ) {
    const response = await handler(
      new Request(`https://example.test${input.path}`, {
        method: input.method ?? "POST",
        headers: {
          authorization: `Bearer ${input.as ?? key}`,
          "content-type": "application/json",
          ...(input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : {}),
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      }),
      { params: Promise.resolve(input.params ?? {}) },
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text), headers: response.headers };
  }

  /** A new application on a new job, so no case leans on another. */
  async function fresh(from: "applied" | "screening" = "applied") {
    const job = await fx.addJob();
    const added = await fx.addApplication({ jobId: job.jobId, stageId: job.stages[from]!.id });
    return { ...added, jobId: job.jobId, stages: job.stages };
  }
  type Fresh = Awaited<ReturnType<typeof fresh>>;

  const mail = (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      );

  const state = async (applicationId: string) =>
    (
      await db
        .select({ status: applications.status, stageId: applications.currentStageId })
        .from(applications)
        .where(eq(applications.id, applicationId))
    )[0]!;

  const asStored = async (applicationId: string) =>
    JSON.stringify(
      success(
        serializeApplication(
          await getApplicationForApi({ workspaceId: fx.workspaceId, applicationId }),
        ),
      ),
    );

  const withChoice = (choice: (typeof CHOICES)[number]) =>
    choice === undefined ? {} : { notifyCandidate: choice };

  const move = (app: { applicationId: string }, body: unknown, extra: Record<string, string> = {}) =>
    call(moveRoute.POST, {
      path: `/api/v1/applications/${app.applicationId}/move`,
      params: { id: app.applicationId },
      body,
      ...extra,
    });
  const reject = (app: { applicationId: string }, body?: unknown) =>
    call(rejectRoute.POST, {
      path: `/api/v1/applications/${app.applicationId}/reject`,
      params: { id: app.applicationId },
      body,
    });
  const cancel = (app: { applicationId: string }, body?: unknown, extra: Record<string, string> = {}) =>
    call(cancelRoute.POST, {
      path: `/api/v1/applications/${app.applicationId}/candidate-email/cancel`,
      params: { id: app.applicationId },
      body,
      ...extra,
    });

  /** The history entry of a rejection. */
  const rejectionEntry = async (applicationId: string) =>
    (
      await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.rejected")))
    )[0]?.metadata;

  async function refusedUnchanged(app: Fresh, response: Awaited<ReturnType<typeof call>>) {
    expect(response.status).toBe(422);
    expect(response.body.error.details.code).toBe("stage_emails_disabled");
    expect(await state(app.applicationId)).toEqual({ status: "active", stageId: app.stages.applied!.id });
    expect(await mail(app.applicationId)).toHaveLength(0);
  }

  describe.each(MODES)("rule %s", (mode) => {
    const sendsUnasked = mode === "legacy" || mode === "automatic";

    it.each(CHOICES)("REST move with notifyCandidate %s", async (choice) => {
      await setMode(mode);
      const app = await fresh();
      const response = await move(app, { toStageId: app.stages.screening!.id, ...withChoice(choice) });

      if (mode === "never" && choice === true) {
        expect(response.status).toBe(422);
        expect(response.body.error.details.code).toBe("stage_emails_disabled");
        expect(await state(app.applicationId)).toEqual({
          status: "active",
          stageId: app.stages.applied!.id,
        });
        expect(await mail(app.applicationId)).toHaveLength(0);
        return;
      }
      expect(response.status).toBe(200);
      const sent = choice === true || (choice !== false && sendsUnasked);
      expect(await mail(app.applicationId)).toHaveLength(sent ? 1 : 0);
      if (choice === undefined) {
        // An older client gets the body it always got, byte for byte.
        expect(response.text).toBe(await asStored(app.applicationId));
        return;
      }
      const reason =
        choice === false ? "caller_skipped" : mode === "never" ? "policy_never" : "needs_choice";
      expect(response.body.data.candidateEmail).toEqual(
        sent
          ? {
              status: "queued",
              reason: null,
              sendAt: mode === "automatic" ? expect.any(String) : null,
              emailId: mode === "automatic" ? expect.any(String) : null,
            }
          : { status: "skipped", reason, sendAt: null, emailId: null },
      );
    });

    it.each(CHOICES)("REST reject with notifyCandidate %s: only never stops it", async (choice) => {
      await setMode(mode);
      const app = await fresh();
      const response = await reject(app, withChoice(choice));

      if (mode === "never" && choice === true) return refusedUnchanged(app, response);
      expect(response.status).toBe(200);
      expect((await state(app.applicationId)).status).toBe("rejected");
      const sent = choice !== false && mode !== "never";
      expect(await mail(app.applicationId)).toHaveLength(sent ? 1 : 0);
      expect(await rejectionEntry(app.applicationId)).toMatchObject({ emailSent: sent });
      if (mode === "never" && choice === "policy") {
        expect(response.body.data.candidateEmail).toEqual({
          status: "skipped",
          reason: "policy_never",
          sendAt: null,
          emailId: null,
        });
      }
      if (choice === undefined) expect(response.text).toBe(await asStored(app.applicationId));
      else {
        expect(response.body.data.candidateEmail.status).toBe(sent ? "queued" : "skipped");
      }
    });

    it("takes `sendEmail` of an older client as the same request", async () => {
      await setMode(mode);
      const rejected = await fresh();
      const moved = await fresh();
      const responses = [
        [rejected, await reject(rejected, { sendEmail: true })],
        [moved, await move(moved, { toStageId: moved.stages.rejected!.id, rejection: { sendEmail: true } })],
      ] as const;
      for (const [app, response] of responses) {
        if (mode === "never") {
          await refusedUnchanged(app, response);
          continue;
        }
        expect(response.status).toBe(200);
        expect(await mail(app.applicationId)).toHaveLength(1);
      }
    });

    it.each([true, undefined])("a workflow that rejects with sendEmail %s is never refused", async (sendEmail) => {
      await setMode(mode);
      const app = await fresh();
      await rejectApplicationForApi({
        workspaceId: fx.workspaceId,
        applicationId: app.applicationId,
        actor: allowAllActor(fx.userId),
        surface: "automation",
        rejection: { sendEmail, emailDelayHours: 24 },
      });
      expect((await state(app.applicationId)).status).toBe("rejected");
      const sent = mode !== "never";
      expect(await mail(app.applicationId)).toHaveLength(sent ? 1 : 0);
      expect(await rejectionEntry(app.applicationId)).toMatchObject({ emailSent: sent });
    });

    it("leaves a rejection made by a person in Harly to that person", async () => {
      await setMode(mode);
      const app = await fresh();
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [app.applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true } },
        source: { surface: "dashboard" },
      });
      expect(await mail(app.applicationId)).toHaveLength(1);
    });

    it.each(CHOICES)("REST move into a rejected stage with notifyCandidate %s", async (choice) => {
      await setMode(mode);
      const app = await fresh();
      const response = await move(app, { toStageId: app.stages.rejected!.id, ...withChoice(choice) });

      if (mode === "never" && choice === true) return refusedUnchanged(app, response);
      expect(response.status).toBe(200);
      expect(await mail(app.applicationId)).toHaveLength(choice === true ? 1 : 0);
      if (choice !== undefined) {
        expect(response.body.data.candidateEmail.status).toBe(
          choice === true ? "queued" : "skipped",
        );
      }
    });

    it.each(CHOICES)("REST hire and withdraw with notifyCandidate %s never email", async (choice) => {
      await setMode(mode);
      const operations: Array<[string, (app: Fresh) => ReturnType<typeof call>]> = [
        [
          "hired",
          async (app) => {
            await fx.addAcceptedOffer(app.applicationId);
            return call(hireRoute.POST, {
              path: `/api/v1/applications/${app.applicationId}/hire`,
              params: { id: app.applicationId },
              body: withChoice(choice),
            });
          },
        ],
        [
          "hired",
          async (app) => {
            await fx.addAcceptedOffer(app.applicationId);
            return move(app, { toStageId: app.stages.hired!.id, ...withChoice(choice) });
          },
        ],
        [
          "withdrawn",
          async (app) => {
            const [stage] = await db
              .insert(jobStages)
              .values({
                workspaceId: fx.workspaceId,
                jobId: app.jobId,
                name: "Withdrawn",
                kind: "withdrawn",
                order: 90,
              })
              .returning();
            return move(app, { toStageId: stage!.id, ...withChoice(choice) });
          },
        ],
      ];
      for (const [outcome, operation] of operations) {
        const app = await fresh();
        const response = await operation(app);
        if (choice === true) {
          expect(response.status).toBe(422);
          expect(response.body.error.details.code).toBe("candidate_email_not_applicable");
          expect((await state(app.applicationId)).status).toBe("active");
        } else {
          expect(response.status).toBe(200);
          expect((await state(app.applicationId)).status).toBe(outcome);
          if (choice === undefined) {
            expect(response.text).toBe(await asStored(app.applicationId));
          } else {
            expect(response.body.data.candidateEmail).toEqual({
              status: "skipped",
              reason: "not_applicable",
              sendAt: null,
              emailId: null,
            });
          }
        }
        expect(await mail(app.applicationId)).toHaveLength(0);
      }
    });
  });

  it.each(CHOICES)("operations without a candidate email, notifyCandidate %s", async (choice) => {
    const answer = choice === true ? 422 : 200;
    const check = (response: Awaited<ReturnType<typeof call>>, ok: number, data: () => unknown) => {
      expect(response.status).toBe(answer === 422 ? 422 : ok);
      if (choice === true) {
        expect(response.body.error.details.code).toBe("candidate_email_not_applicable");
      } else if (choice === undefined) expect(response.text).not.toContain("candidateEmail");
      else expect(data()).toMatchObject({ status: "skipped", reason: "not_applicable" });
    };
    const job = await fx.addJob();
    const newCandidate = async () => {
      const [row] = await db
        .insert(candidates)
        .values({
          workspaceId: fx.workspaceId,
          firstName: "Sam",
          lastName: "Example",
          email: `sam-${randomUUID()}@example.test`,
        })
        .returning({ id: candidates.id });
      return row!.id;
    };

    const created = await call(applicationsRoute.POST, {
      path: "/api/v1/applications",
      body: { jobId: job.jobId, candidateId: await newCandidate(), ...withChoice(choice) },
    });
    check(created, 201, () => created.body.data.candidateEmail);

    const bulk = await call(bulkRoute.POST, {
      path: "/api/v1/applications/bulk",
      body: {
        jobId: job.jobId,
        candidateIds: [await newCandidate(), await newCandidate()],
        ...withChoice(choice),
      },
    });
    check(bulk, 201, () => bulk.body.data.items[1].candidateEmail);

    const [entry] = await db
      .insert(poolEntries)
      .values({ workspaceId: fx.workspaceId, candidateId: await newCandidate(), source: "sourced", addedById: fx.userId })
      .returning({ id: poolEntries.id });
    const assigned = await call(assignRoute.POST, {
      path: `/api/v1/pool-entries/${entry!.id}/assign`,
      params: { id: entry!.id },
      body: { jobId: job.jobId, ...withChoice(choice) },
    });
    check(assigned, 201, () => assigned.body.data.candidateEmail);

    const offered = await fresh();
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: offered.applicationId,
        candidateId: offered.candidateId,
        jobId: offered.jobId,
        status: "sent",
        title: "Fixture offer",
        createdById: fx.userId,
      })
      .returning({ id: offers.id });
    const decided = await call(offerDecisionRoute.POST, {
      path: `/api/v1/offers/${offer!.id}/decision`,
      params: { id: offer!.id },
      body: { decision: "accepted", ...withChoice(choice) },
    });
    check(decided, 200, () => decided.body.data.candidateEmail);
    expect((await state(offered.applicationId)).status).toBe(choice === true ? "active" : "hired");

    const merged = await fresh();
    const archived = await call(archiveRoute.POST, {
      path: `/api/v1/jobs/${merged.jobId}/stages/${merged.stages.applied!.id}/archive`,
      params: { id: merged.jobId, stageId: merged.stages.applied!.id },
      body: { mergeIntoStageId: merged.stages.screening!.id, ...withChoice(choice) },
    });
    check(archived, 200, () => archived.body.data.candidateEmail);
    expect(await mail(merged.applicationId)).toHaveLength(0);
  });

  it("refuses a contradictory choice and changes nothing", async () => {
    const app = await fresh();
    for (const response of [
      await reject(app, { sendEmail: true, notifyCandidate: false }),
      await move(app, {
        toStageId: app.stages.rejected!.id,
        rejection: { sendEmail: false },
        notifyCandidate: true,
      }),
    ]) {
      expect(response.status).toBe(422);
      expect(response.body.error.details.code).toBe("candidate_email_conflict");
    }
    expect((await state(app.applicationId)).status).toBe("active");
    expect((await move(app, { toStageId: app.stages.screening!.id, notifyCandidate: "yes" })).status).toBe(422);
  });

  it("replays the same answer and sends once", async () => {
    await setMode("automatic");
    const app = await fresh();
    const body = { toStageId: app.stages.screening!.id, notifyCandidate: true };
    const idempotencyKey = randomUUID();
    const first = await move(app, body, { idempotencyKey });
    const again = await move(app, body, { idempotencyKey });

    // Stored as jsonb, so the same answer with its keys in another order.
    expect(again.body).toEqual(first.body);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await mail(app.applicationId)).toHaveLength(1);

    // Without the key the repeat changes nothing either, and says so.
    const repeated = await move(app, body);
    expect(repeated.body.data.candidateEmail).toMatchObject({ status: "skipped", reason: "unchanged" });
    expect(await mail(app.applicationId)).toHaveLength(1);
  });

  it("sends one email when the same move arrives twice at once", async () => {
    const app = await fresh();
    const body = { toStageId: app.stages.screening!.id, notifyCandidate: true };
    const responses = await Promise.all([move(app, body), move(app, body), move(app, body)]);

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(responses.filter((r) => r.body.data.candidateEmail.status === "queued")).toHaveLength(1);
    expect(await mail(app.applicationId)).toHaveLength(1);
  });

  it("cancels a waiting stage email, once or many times", async () => {
    await setMode("automatic");
    const app = await fresh();
    const moved = await move(app, { toStageId: app.stages.screening!.id, notifyCandidate: "policy" });
    const { emailId } = moved.body.data.candidateEmail;

    const wrong = await cancel(app, { emailId: randomUUID() });
    expect(wrong.body.data).toEqual({ cancelled: false, reason: "nothing_waiting" });

    const both = await Promise.all([cancel(app, { emailId }), cancel(app)]);
    for (const response of [...both, await cancel(app, { emailId })]) {
      expect(response.body.data).toEqual({ cancelled: true, reason: null });
    }
    expect((await mail(app.applicationId)).map((row) => row.status)).toEqual(["cancelled"]);

    const audits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.workspaceId, fx.workspaceId),
          eq(auditLogs.resourceId, app.applicationId),
          eq(auditLogs.action, "application.candidate_email_cancelled"),
        ),
      );
    expect(audits[0]?.metadata).toEqual({ surface: "api" });
  });

  it("says nothing about a held rejection to the cancel call", async () => {
    const held = await fresh();
    const plain = await fresh();
    const rejected = await reject(held, { emailDelayHours: 24, notifyCandidate: true });
    expect(rejected.body.data.candidateEmail).toEqual({
      status: "held",
      reason: null,
      sendAt: expect.any(String),
      emailId: null,
    });

    const [a, b] = [await cancel(held), await cancel(plain)];
    expect(a.text).toBe(b.text);
    expect((await mail(held.applicationId)).map((row) => row.status)).toEqual(["pending"]);
  });

  it("answers status_hidden where the workspace hides application status", async () => {
    await setMode("legacy", { portalShowApplicationStatus: false });
    const app = await fresh();
    const moved = await move(app, { toStageId: app.stages.screening!.id, notifyCandidate: true });
    expect(moved.body.data.candidateEmail).toMatchObject({ status: "skipped", reason: "status_hidden" });
  });

  it("records the surface in the application's history", async () => {
    const app = await fresh();
    await reject(app, { sendEmail: false });
    const events = await db
      .select({ type: activityEvents.type, metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(eq(activityEvents.entityId, app.applicationId));
    expect(events.map((event) => (event.metadata as { surface?: string }).surface)).toEqual(
      events.map(() => "api"),
    );
  });

  describe("permissions and isolation", () => {
    it("refuses keys without the scope, outside the role scope and of another workspace", async () => {
      const app = await fresh();
      const readOnly = await mintKey(fx.workspaceId, fx.userId, ["applications:read", "jobs:read"]);
      const foreign = await mintKey(other.workspaceId, other.userId);

      const scopedUser = `scoped-${randomUUID().slice(0, 8)}`;
      await db.insert(user).values({
        id: scopedUser,
        name: "Scoped",
        email: `${scopedUser}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await db.insert(customRoles).values({
        workspaceId: fx.workspaceId,
        key: scopedUser,
        name: scopedUser,
        permissions: ["jobs:view", "jobs:edit", "candidates:view", "candidates:move"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      });
      await join(fx.workspaceId, scopedUser, scopedUser);
      const scoped = await mintKey(fx.workspaceId, scopedUser, ["applications:write", "jobs:read", "jobs:write", "stages:write"]);

      const policyPath = `/api/v1/jobs/${app.jobId}/email-policy`;
      const stageId = app.stages.screening!.id;
      for (const [as, status] of [
        [readOnly, 403],
        [foreign, 404],
        [scoped, 404],
      ] as const) {
        expect((await cancel(app, {}, { as })).status).toBe(status);
        expect((await move(app, { toStageId: stageId, notifyCandidate: true }, { as })).status).toBe(status);
        const patched = await call(jobPolicyRoute.PATCH, {
          path: policyPath,
          params: { id: app.jobId },
          method: "PATCH",
          body: { rule: "automatic" },
          as,
        });
        expect(patched.status).toBe(status);
        const stagePatched = await call(stagePolicyRoute.PATCH, {
          path: `/api/v1/jobs/${app.jobId}/stages/${stageId}/email-policy`,
          params: { id: app.jobId, stageId },
          method: "PATCH",
          body: { rule: "automatic" },
          as,
        });
        expect(stagePatched.status).toBe(status);
      }
      for (const [as, status] of [
        [foreign, 404],
        [scoped, 404],
      ] as const) {
        const read = await call(jobPolicyRoute.GET, {
          path: policyPath,
          params: { id: app.jobId },
          method: "GET",
          as,
        });
        expect(read.status).toBe(status);
      }
      expect((await state(app.applicationId)).stageId).toBe(app.stages.applied!.id);
      const [job] = await db.select().from(jobs).where(eq(jobs.id, app.jobId));
      expect(job!.stageEmailMode).toBeNull();
    });

    it("reads and sets the rules, saying where each comes from", async () => {
      await setMode("never");
      const app = await fresh();
      const get = () =>
        call(jobPolicyRoute.GET, {
          path: `/api/v1/jobs/${app.jobId}/email-policy`,
          params: { id: app.jobId },
          method: "GET",
        });
      const setStage = (stageId: string, rule: string | null) =>
        call(stagePolicyRoute.PATCH, {
          path: `/api/v1/jobs/${app.jobId}/stages/${stageId}/email-policy`,
          params: { id: app.jobId, stageId },
          method: "PATCH",
          body: { rule },
        });
      expect((await get()).body.data.effective).toEqual({ mode: "never", source: "workspace" });
      await setMode("legacy");

      await call(jobPolicyRoute.PATCH, {
        path: `/api/v1/jobs/${app.jobId}/email-policy`,
        params: { id: app.jobId },
        method: "PATCH",
        body: { rule: "ask" },
      });
      const set = await setStage(app.stages.screening!.id, "automatic");
      expect(set.status).toBe(200);
      const byId = new Map(
        (set.body.data.stages as Array<{ stageId: string }>).map((stage) => [stage.stageId, stage]),
      );
      expect(byId.get(app.stages.screening!.id)).toMatchObject({
        rule: "automatic",
        effective: { mode: "automatic", source: "stage" },
        emailsByDefault: true,
      });
      expect(byId.get(app.stages.interview!.id)).toMatchObject({
        rule: null,
        effective: { mode: "ask", source: "job" },
        emailsByDefault: false,
      });
      expect(byId.get(app.stages.rejected!.id)).toMatchObject({ effective: null });

      const terminal = await setStage(app.stages.hired!.id, "automatic");
      expect(terminal.status).toBe(422);
      expect(terminal.body.error.details.code).toBe("stage_has_no_stage_email");
      expect((await setStage(other.stages.applied!.id, "never")).status).toBe(404);

      await setStage(app.stages.screening!.id, null);
      await setMode("legacy");
      await call(jobPolicyRoute.PATCH, {
        path: `/api/v1/jobs/${app.jobId}/email-policy`,
        params: { id: app.jobId },
        method: "PATCH",
        body: { rule: null },
      });
      expect((await get()).body.data.effective).toEqual({ mode: "legacy", source: "none" });
    });
  });

  describe("MCP", () => {
    const tool = (name: string) =>
      [...candidatesTools, ...jobsTools].find((found) => found.name === name)!;
    const run = async (name: string, input: Record<string, unknown>) =>
      (await tool(name).run(tool(name).input.parse(input), {
        workspaceId: fx.workspaceId,
        userId: fx.userId,
        clientName: "test",
        appOrigin: "https://example.test",
      } as never)) as Record<string, never>;

    it.each(MODES)("move and preview agree under %s", async (mode) => {
      await setMode(mode);
      const app = await fresh();
      const stageId = app.stages.screening!.id;
      const preview = await run("applications_preview_move", {
        applicationIds: [app.applicationId],
        stageId,
      });
      const byDefault = mode === "legacy" || mode === "automatic";
      expect(preview.emailedByDefault).toBe(byDefault ? 1 : 0);
      expect(preview.emailedIfAsked).toBe(mode === "never" ? 0 : 1);
      expect(await mail(app.applicationId)).toHaveLength(0);

      const moved = await run("applications_move_stage", {
        applicationId: app.applicationId,
        stageId,
      });
      expect(moved.candidateEmail).toMatchObject({ status: byDefault ? "queued" : "skipped" });
      expect(await mail(app.applicationId)).toHaveLength(byDefault ? 1 : 0);
    });

    it("refuses to go above never, with the code", async () => {
      await setMode("never");
      const app = await fresh();
      for (const name of ["applications_move_stage", "applications_bulk_move"]) {
        await expect(
          run(name, {
            applicationId: app.applicationId,
            applicationIds: [app.applicationId],
            stageId: app.stages.screening!.id,
            notifyCandidate: true,
          }),
        ).rejects.toThrow(/^stage_emails_disabled: /);
      }
      expect((await state(app.applicationId)).stageId).toBe(app.stages.applied!.id);
    });

    it("answers each application of a bulk change", async () => {
      await setMode("automatic");
      const first = await fresh();
      const second = await fx.addApplication({ jobId: first.jobId, stageId: first.stages.applied!.id });
      const third = await fx.addApplication({ jobId: first.jobId, stageId: first.stages.screening!.id });
      const applicationIds = [first.applicationId, second.applicationId, third.applicationId];

      const moved = await run("applications_bulk_move", {
        applicationIds,
        stageId: first.stages.screening!.id,
      });
      expect(moved.candidateEmails).toEqual({ queued: 2, held: 0, skipped: 1 });
      expect(moved.items).toHaveLength(3);

      const cancelled = await run("applications_cancel_candidate_email", {
        applicationId: first.applicationId,
      });
      expect(cancelled).toEqual({ cancelled: true, reason: null });

      const rejected = await run("applications_reject", {
        applicationIds,
        reasonCode: "other",
        sendEmail: true,
        emailDelayHours: 4,
      });
      expect(rejected.candidateEmails).toEqual({ queued: 0, held: 3, skipped: 0 });
      const history = await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(
          and(
            inArray(activityEvents.entityId, applicationIds),
            eq(activityEvents.type, "application.rejected"),
          ),
        );
      expect(history.map((row) => (row.metadata as { surface?: string }).surface)).toEqual([
        "mcp",
        "mcp",
        "mcp",
      ]);
    });

    it("refuses a rejection email where the rule never sends, and rejects without it", async () => {
      await setMode("never");
      const app = await fresh();
      const args = { applicationIds: [app.applicationId], reasonCode: "other" };
      await expect(run("applications_reject", { ...args, sendEmail: true })).rejects.toThrow(/^stage_emails_disabled: /);
      expect((await state(app.applicationId)).status).toBe("active");
      await run("applications_reject", { ...args, sendEmail: false });
      expect((await state(app.applicationId)).status).toBe("rejected");
      expect(await mail(app.applicationId)).toHaveLength(0);
    });

    it("takes the choice when reopening and refuses it where there is no email", async () => {
      await setMode("ask");
      const app = await fresh("screening");
      await run("applications_reject", {
        applicationIds: [app.applicationId],
        reasonCode: "other",
        sendEmail: false,
      });
      await expect(
        run("applications_set_status", {
          applicationIds: [app.applicationId],
          status: "active",
          sendEmail: false,
          notifyCandidate: true,
        }),
      ).rejects.toThrow(/^candidate_email_conflict/);
      const reopened = await run("applications_set_status", {
        applicationIds: [app.applicationId],
        status: "active",
        notifyCandidate: true,
      });
      expect(reopened.candidateEmails).toEqual({ queued: 1, held: 0, skipped: 0 });
      for (const status of ["hired", "withdrawn"]) {
        await expect(
          run("applications_set_status", {
            applicationIds: [app.applicationId],
            status,
            notifyCandidate: true,
          }),
        ).rejects.toThrow(/^candidate_email_not_applicable/);
      }
      expect((await state(app.applicationId)).status).toBe("active");
    });

    it("sets a rule and records who did it from where", async () => {
      const app = await fresh();
      const policy = await run("jobs_set_email_policy", { jobId: app.jobId, rule: "ask" });
      expect(policy.jobRule).toBe("ask");
      expect((await run("jobs_get_email_policy", { jobId: app.jobId })).effective).toEqual({
        mode: "ask",
        source: "job",
      });
      const [entry] = await db
        .select({ metadata: auditLogs.metadata })
        .from(auditLogs)
        .where(
          and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.resourceId, app.jobId)),
        );
      expect(entry?.metadata).toMatchObject({ from: "inherit", to: "ask", surface: "mcp" });
      await expect(run("jobs_get_email_policy", { jobId: other.jobId })).rejects.toThrow(/not found/i);
    });
  });
});
