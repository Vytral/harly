/**
 * "Also tell the team": who hears that somebody entered a stage, from the same
 * decision the preview shows, once each, and never anyone who may not see them.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  applications,
  auditLogs,
  candidates,
  customRoles,
  db,
  emailOutbox,
  jobHiringTeam,
  jobStages,
  member,
  notificationPreferences,
  notifications,
  subscriptions,
  teamEmailQueue,
  user,
  workspaceSettings,
  type StageTeamNotice,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import * as noticesRoute from "@/app/api/v1/jobs/[id]/team-notices/route";
import * as noticeRoute from "@/app/api/v1/jobs/[id]/stages/[stageId]/team-notice/route";
import { sendApplicationReceivedEmails } from "@/features/applications/notifications";
import { sendNotices } from "@/features/bulk/notices";
import { notifyInboxEvent } from "@/server/notify/inbox";

import { saveCandidateEmailSettings, getCandidateEmailSettings } from "./email-rules";

describe.skipIf(!runPipelineIntegration)("telling the team when somebody enters a stage", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const people = {} as Record<"actor" | "owner" | "onTeam" | "manager" | "named" | "outsider", string>;
  let key = "";

  async function addMember(name: string, role = "recruiter") {
    const userId = `${name}-${randomUUID().slice(0, 8)}`;
    await db.insert(user).values({
      id: userId,
      name,
      email: `${userId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: fx.workspaceId,
      userId,
      role,
      createdAt: new Date(),
    });
    return userId;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    await db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: other.workspaceId,
      userId: other.userId,
      role: "owner",
      createdAt: new Date(),
    });
    for (const name of ["actor", "owner", "onTeam", "manager", "named"] as const) {
      people[name] = await addMember(name);
    }
    // May see candidates of assigned jobs only, and is on none.
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "assigned_only",
      name: "Assigned only",
      permissions: ["jobs:view", "candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    people.outsider = await addMember("outsider", "assigned_only");
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId: fx.workspaceId,
      name: "team rule",
      type: "secret",
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes: ["jobs:read", "stages:write"],
      createdById: fx.userId,
    });
    key = generated.raw;
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });
  beforeEach(async () => {
    await db.delete(notificationPreferences).where(eq(notificationPreferences.workspaceId, fx.workspaceId));
    await db.delete(subscriptions).where(eq(subscriptions.workspaceId, fx.workspaceId));
  });

  /** A job with a hiring team, one application owned by `owner`, and a rule on Interview. */
  async function world(notice: StageTeamNotice | null) {
    const job = await fx.addJob();
    await db.insert(jobHiringTeam).values(
      (
        [
          [people.onTeam, "recruiter"],
          [people.manager, "hiring_manager"],
        ] as const
      ).map(([userId, role]) => ({ workspaceId: fx.workspaceId, jobId: job.jobId, userId, role })),
    );
    const stageId = job.stages.interview!.id;
    await db.update(jobStages).set({ teamNotice: notice }).where(eq(jobStages.id, stageId));
    const add = async () => {
      const added = await fx.addApplication({ jobId: job.jobId, stageId });
      await db
        .update(applications)
        .set({ ownerId: people.owner })
        .where(eq(applications.id, added.applicationId));
      return added;
    };
    return { jobId: job.jobId, stageId, add };
  }

  const entered = (app: { applicationId: string; candidateId: string }, at: { jobId: string; stageId: string }, eventId = randomUUID()) =>
    notifyInboxEvent(
      fx.workspaceId,
      "application.stage_changed",
      {
        application: { id: app.applicationId, candidateId: app.candidateId, jobId: at.jobId },
        toStageId: at.stageId,
      },
      people.actor,
      eventId,
    );

  const bell = async (userId: string, applicationCandidate: string) =>
    db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, fx.workspaceId),
          eq(notifications.userId, userId),
          sql`${notifications.href} like ${`%${applicationCandidate}%`}`,
        ),
      );
  const queued = (userId: string, candidateId: string) =>
    db
      .select()
      .from(teamEmailQueue)
      .where(and(eq(teamEmailQueue.userId, userId), eq(teamEmailQueue.candidateId, candidateId)));

  it("tells nobody extra without a rule", async () => {
    const at = await world(null);
    const app = await at.add();
    await entered(app, at);
    // Those who hear of every move, as before, and no email for them.
    expect(await bell(people.onTeam, app.candidateId)).toHaveLength(1);
    expect(await bell(people.named, app.candidateId)).toHaveLength(0);
    for (const userId of Object.values(people)) {
      expect(await queued(userId, app.candidateId)).toHaveLength(0);
    }
  });

  it("tells whom the rule names, once each, never the person who moved", async () => {
    const at = await world({
      owner: true,
      team: true,
      roles: ["hiring_manager"],
      userIds: [people.named, people.manager, people.actor, people.outsider],
    });
    const app = await at.add();
    const eventId = randomUUID();
    // Retried, and by two schedulers at once.
    await Promise.all([entered(app, at, eventId), entered(app, at, eventId)]);
    await entered(app, at, eventId);

    for (const name of ["owner", "onTeam", "manager", "named"] as const) {
      expect(await bell(people[name], app.candidateId), name).toHaveLength(1);
      expect(await queued(people[name], app.candidateId), name).toHaveLength(1);
    }
    for (const name of ["actor", "outsider"] as const) {
      expect(await bell(people[name], app.candidateId), name).toHaveLength(0);
      expect(await queued(people[name], app.candidateId), name).toHaveLength(0);
    }
    // Members only: nothing is addressed to anyone else.
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).toHaveLength(0);
  });

  it("respects what each person chose, and mute", async () => {
    const at = await world({ userIds: [people.named, people.owner, people.manager] });
    await db.insert(notificationPreferences).values([
      { workspaceId: fx.workspaceId, userId: people.named, categories: { stage_outcome: { email: "off" } } },
      { workspaceId: fx.workspaceId, userId: people.owner, categories: { stage_outcome: { email: "digest", inApp: false } } },
    ]);
    await db.insert(subscriptions).values({
      workspaceId: fx.workspaceId,
      userId: people.manager,
      jobId: at.jobId,
      state: "muted",
    });
    const app = await at.add();
    await entered(app, at);

    expect(await bell(people.named, app.candidateId)).toHaveLength(1);
    expect(await queued(people.named, app.candidateId)).toHaveLength(0);
    expect(await bell(people.owner, app.candidateId)).toHaveLength(0);
    expect((await queued(people.owner, app.candidateId)).map((row) => row.mode)).toEqual(["digest"]);
    expect(await bell(people.manager, app.candidateId)).toHaveLength(0);
    expect(await queued(people.manager, app.candidateId)).toHaveLength(0);
  });

  it("says nothing to an internal applicant about themselves", async () => {
    const at = await world({ userIds: [people.named] });
    const app = await at.add();
    await db
      .update(candidates)
      .set({ email: `${people.named}@example.test` })
      .where(eq(candidates.id, app.candidateId));
    await entered(app, at);
    expect(await bell(people.named, app.candidateId)).toHaveLength(0);
    expect(await queued(people.named, app.candidateId)).toHaveLength(0);
  });

  it("names nobody in the rule's notice when review is without names", async () => {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiResumeAnonymization: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiResumeAnonymization: true } });
    const at = await world({ userIds: [people.named] });
    const app = await at.add();
    await entered(app, at);
    const [notice] = await bell(people.named, app.candidateId);
    expect(`${notice!.title} ${notice!.body} ${JSON.stringify(notice!.metadata)}`).not.toContain("Fixture ");
    await db.update(workspaceSettings).set({ aiResumeAnonymization: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("sends one notice and one line per person for a bulk move of many", async () => {
    const at = await world({ userIds: [people.named] });
    const apps = [];
    for (let i = 0; i < 12; i++) apps.push(await at.add());
    const { bulkOperationItems, bulkOperations } = await import("@harly/db");
    const [operation] = await db
      .insert(bulkOperations)
      .values({
        workspaceId: fx.workspaceId,
        createdById: people.actor,
        action: "move",
        params: { action: "move" },
        total: apps.length,
        status: "done",
        idempotencyKey: randomUUID(),
      })
      .returning();
    await db.insert(bulkOperationItems).values(
      apps.map((app) => ({
        workspaceId: fx.workspaceId,
        operationId: operation!.id,
        applicationId: app.applicationId,
        candidateId: app.candidateId,
        status: "done" as const,
      })),
    );

    await sendNotices(operation!);
    await sendNotices(operation!);

    const told = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, people.named), eq(notifications.dedupeKey, `bulk-team:${operation!.id}`)));
    expect(told).toHaveLength(1);
    const lines = await db
      .select()
      .from(teamEmailQueue)
      .where(and(eq(teamEmailQueue.userId, people.named), sql`${teamEmailQueue.dedupeKey} like ${`bulk-team:${operation!.id}:%`}`));
    // Queued for one email, not sent one by one.
    expect(lines).toHaveLength(apps.length);
    // (Another suite on this database may already have sent the batched one.)
    const single = (await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).filter(
      (row) => row.kind !== "team.digest",
    );
    expect(single).toEqual([]);
  });

  async function call(handler: (request: Request, context?: unknown) => Promise<Response>, path: string, params: Record<string, string>, body?: unknown) {
    const response = await handler(
      new Request(`https://example.test${path}`, {
        method: body === undefined ? "GET" : "PATCH",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve(params) },
    );
    return { status: response.status, body: await response.json() };
  }

  it("reads and sets the rule over REST, for members of this workspace only", async () => {
    const at = await world(null);
    const set = (teamNotice: unknown, stageId = at.stageId) =>
      call(noticeRoute.PATCH, `/api/v1/jobs/${at.jobId}/stages/${stageId}/team-notice`, { id: at.jobId, stageId }, { teamNotice });

    const saved = await set({ owner: true, userIds: [people.named, people.named] });
    expect(saved.status).toBe(200);
    const read = await call(noticesRoute.GET, `/api/v1/jobs/${at.jobId}/team-notices`, { id: at.jobId });
    expect(
      (read.body.data.stages as Array<{ stageId: string }>).find((stage) => stage.stageId === at.stageId),
    ).toMatchObject({ teamNotice: { owner: true, userIds: [people.named] } });

    const foreign = await set({ userIds: [other.userId] });
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.details.code).toBe("unknown_member");
    expect((await set({ userIds: ["someone@outside.test"] })).status).toBe(422);
    expect((await set({ emails: ["a@b.test"] })).status).toBe(422);
    expect((await set({ owner: true }, other.stages.interview!.id)).status).toBe(404);
    const elsewhere = await call(noticesRoute.GET, `/api/v1/jobs/${other.jobId}/team-notices`, { id: other.jobId });
    expect(elsewhere.status).toBe(404);

    expect((await set({})).status).toBe(200);
    const [stage] = await db.select().from(jobStages).where(eq(jobStages.id, at.stageId));
    expect(stage!.teamNotice).toBeNull();
    const audits = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.resourceId, at.stageId)));
    expect(audits.map((row) => row.action)).toContain("job.stage_team_notice_updated");
  });

  it("stops the application confirmation when the workspace switches it off", async () => {
    const saved = await saveCandidateEmailSettings(fx.workspaceId, {
      receivedEmail: { from: null, to: false },
    });
    expect(saved.ok).toBe(true);
    expect((await getCandidateEmailSettings(fx.workspaceId)).receivedEmail).toBe(false);
    const send = () => {
      const applicationId = randomUUID();
      return sendApplicationReceivedEmails({
        workspaceId: fx.workspaceId,
        workspaceName: "Fixture",
        workspaceSlug: "fixture",
        applicationId,
        candidateId: randomUUID(),
        candidateEmail: "synthetic@example.test",
        candidateFirstName: "Sam",
        candidateName: "Sam Example",
        jobTitle: "Engineer",
        ownerEmails: [],
      } as never).then(() =>
        db
          .select()
          .from(emailOutbox)
          .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`)),
      );
    };
    expect(await send()).toHaveLength(0);
    await saveCandidateEmailSettings(fx.workspaceId, { receivedEmail: { from: false, to: true } });
    expect((await send()).map((row) => row.kind)).toEqual(["application.received.candidate"]);
  });
});
