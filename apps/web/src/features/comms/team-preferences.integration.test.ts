import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  cronRuns,
  customRoles,
  db,
  emailOutbox,
  jobHiringTeam,
  member,
  notificationPreferences,
  notifications,
  subscriptions,
  tasks,
  teamEmailQueue,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "" }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: session.workspaceId },
    user: { id: session.userId },
    roleKey: session.roleKey,
  })),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { notifyInboxEvent } from "@/server/notify/inbox";

import { decide, mailboxKey, type CommsEvent } from "./decide";
import { notify, notifyMany, type NotifyInput } from "./notify";
import {
  getMyNotificationPreferences,
  setSubscription,
  updateMyNotificationPreferences,
} from "./preferences";
import { mayStillEmailMember } from "./team-email-access";

describe("mailboxKey", () => {
  it("ignores case, surrounding space and a +tag, and nothing else", () => {
    for (const same of ["Ana@Example.test", "  ana@example.test ", "ana+jobs@example.test", "ANA+a+b@EXAMPLE.TEST"]) {
      expect(mailboxKey(same)).toBe("ana@example.test");
    }
    for (const different of ["a.na@example.test", "ana@example.org", "+ana@example.test"]) {
      expect(mailboxKey(different)).not.toBe("ana@example.test");
    }
  });
});

describe.skipIf(!runPipelineIntegration)("team preferences and delivery (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  const ids = {} as Record<"owner" | "admin" | "teammate" | "bystander" | "outsider", string>;
  const emails = new Map<string, string>();

  async function addMember(role: string, options: { onTeam?: boolean; workspaceId?: string } = {}) {
    const id = `member-${randomUUID()}`;
    users.push(id);
    emails.set(id, `${id}@example.test`);
    const workspaceId = options.workspaceId ?? fx.workspaceId;
    await db.insert(user).values({
      id,
      name: id,
      email: emails.get(id)!,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db
      .insert(member)
      .values({ id, organizationId: workspaceId, userId: id, role, createdAt: new Date() });
    if (options.onTeam) {
      await db.insert(jobHiringTeam).values({ workspaceId, jobId: fx.jobId, userId: id });
    }
    return id;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "nothing",
      name: "Nothing",
      permissions: [],
      scope: {},
    });
    ids.owner = await addMember("owner");
    ids.admin = await addMember("admin");
    ids.teammate = await addMember("recruiter", { onTeam: true });
    ids.bystander = await addMember("recruiter");
    ids.outsider = await addMember("interviewer");
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    for (const id of users) await db.delete(user).where(eq(user.id, id));
  });
  beforeEach(async () => {
    await db.delete(subscriptions).where(eq(subscriptions.workspaceId, fx.workspaceId));
    await db
      .delete(notificationPreferences)
      .where(eq(notificationPreferences.workspaceId, fx.workspaceId));
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  const as = (userId: string, roleKey = "recruiter") =>
    Object.assign(session, { workspaceId: fx.workspaceId, userId, roleKey });
  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const team = async (event: CommsEvent) => {
    const decision = await decide({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event,
    });
    return Object.fromEntries(
      decision.team.map((row) => [row.userId, `${row.because}:${row.inApp ? "app" : "-"}:${row.email.mode}`]),
    );
  };
  const newApplication = (applicationId: string): CommsEvent => ({
    kind: "team",
    type: "application.new",
    applicationId,
  });

  it("takes the member's choice, then the workspace default, then 0.6.4", async () => {
    const { applicationId } = await add();
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      teamNotificationDefaults: { new_applications: { email: "batch" } },
    });
    // The default changes how the team is emailed, not who: admins stay off.
    expect(await team(newApplication(applicationId))).toEqual({
      [ids.owner]: "admin:app:off",
      [ids.admin]: "admin:app:off",
      [ids.teammate]: "team:app:batch",
    });

    as(ids.teammate);
    await updateMyNotificationPreferences({
      categories: { new_applications: { email: "off", inApp: false } },
    });
    as(ids.admin, "admin");
    await updateMyNotificationPreferences({ categories: { new_applications: { email: "digest" } } });
    expect(await team(newApplication(applicationId))).toEqual({
      [ids.owner]: "admin:app:off",
      [ids.admin]: "admin:app:digest",
      [ids.teammate]: "team:-:off",
    });
  });

  it("adds followers, removes the muted and lets the candidate win over the job", async () => {
    const { applicationId, candidateId } = await add();
    as(ids.bystander);
    await setSubscription({ jobId: fx.jobId, state: "following" });
    as(ids.teammate);
    await setSubscription({ jobId: fx.jobId, state: "muted" });
    expect(await team(newApplication(applicationId))).toEqual({
      [ids.owner]: "admin:app:off",
      [ids.admin]: "admin:app:off",
      [ids.bystander]: "follower:app:now",
    });
    // A mention names the person: muting does not silence it.
    expect(
      await team({ kind: "team", type: "mention", candidateId, recipients: [ids.teammate] }),
    ).toEqual({ [ids.teammate]: "explicit:app:off" });

    await setSubscription({ candidateId, state: "following" });
    expect((await team(newApplication(applicationId)))[ids.teammate]).toBe("team:app:now");
    await setSubscription({ candidateId, state: null });
    await setSubscription({ jobId: fx.jobId, state: null });
    expect((await team(newApplication(applicationId)))[ids.teammate]).toBe("team:app:now");
  });

  it("adds an owner outside the team only once they ask for the kind", async () => {
    const { applicationId } = await add();
    await db
      .update(applications)
      .set({ ownerId: ids.bystander })
      .where(eq(applications.id, applicationId));
    expect((await team(newApplication(applicationId)))[ids.bystander]).toBeUndefined();
    as(ids.bystander);
    await updateMyNotificationPreferences({ categories: { new_applications: { email: "now" } } });
    expect((await team(newApplication(applicationId)))[ids.bystander]).toBe("owner:app:now");
  });

  it("stores only the member's own, strictly validated preferences", async () => {
    as(ids.teammate);
    for (const bad of [
      { categories: { delivery_privacy: { inApp: false } } },
      { categories: { mentions: { email: "batch" } } },
      { categories: { nonsense: { inApp: true } } },
      { categories: { mentions: { sms: true } } },
      { userId: ids.admin },
      { quietStart: 60 },
      { quietStart: 60, quietEnd: null },
      { digestMinute: 1440 },
      { digestDays: [7] },
      { timezone: "Mars/Olympus" },
    ]) {
      await expect(updateMyNotificationPreferences(bad as never)).rejects.toMatchObject({
        status: 422,
      });
    }
    expect(await db.$count(notificationPreferences, eq(notificationPreferences.workspaceId, fx.workspaceId))).toBe(0);

    await updateMyNotificationPreferences({ quietStart: 1200, quietEnd: 420, timezone: "Europe/Madrid" });
    const saved = await updateMyNotificationPreferences({ categories: { interviews: { email: "off" } } });
    expect(saved).toMatchObject({
      categories: { interviews: { email: "off" } },
      quietStart: 1200,
      quietEnd: 420,
      timezone: "Europe/Madrid",
      digestMinute: 480,
    });
    as(ids.admin, "admin");
    expect((await getMyNotificationPreferences()).categories).toEqual({});

    // Turning interview email off silences reminders, never the invitation.
    const { applicationId } = await add();
    const about = { applicationId, recipients: [ids.teammate] };
    expect(await team({ kind: "team", type: "interview.reminder", ...about })).toEqual({
      [ids.teammate]: "explicit:app:off",
    });
    expect(await team({ kind: "team", type: "interview.invite", ...about })).toEqual({
      [ids.teammate]: "explicit:app:now",
    });
  });

  it("refuses to follow what the member may not see, or another workspace's records", async () => {
    const { candidateId } = await add();
    const foreign = await other.addApplication({ stageId: other.stages.screening!.id });
    as(ids.outsider, "interviewer");
    await expect(setSubscription({ jobId: fx.jobId, state: "following" })).rejects.toThrow();
    await expect(setSubscription({ candidateId, state: "following" })).rejects.toThrow();
    as(ids.owner, "owner");
    await expect(setSubscription({ jobId: other.jobId, state: "muted" })).rejects.toThrow();
    await expect(
      setSubscription({ candidateId: foreign.candidateId, state: "following" }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      setSubscription({ jobId: fx.jobId, candidateId, state: "following" } as never),
    ).rejects.toMatchObject({ status: 422 });
    expect(await db.$count(subscriptions, eq(subscriptions.workspaceId, fx.workspaceId))).toBe(0);

    as(ids.teammate);
    await Promise.all(
      Array.from({ length: 4 }, () => setSubscription({ candidateId, state: "following" })),
    );
    await setSubscription({ candidateId, state: "muted" });
    expect(
      await db.select({ state: subscriptions.state }).from(subscriptions).where(eq(subscriptions.userId, ids.teammate)),
    ).toEqual([{ state: "muted" }]);
  });

  it("keeps a task's notice from the person it is about, and from nobody else who owns one", async () => {
    const { candidateId } = await add();
    const about = (recipient: string): CommsEvent => ({
      kind: "team",
      type: "assignment",
      candidateId,
      recipients: [recipient],
      ownRecord: true,
    });
    expect(await team(about(ids.outsider))).toEqual({ [ids.outsider]: "explicit:app:off" });
    await db
      .update(candidates)
      .set({ email: emails.get(ids.outsider)!.replace("@", "+cv@") })
      .where(eq(candidates.id, candidateId));
    expect(await team(about(ids.outsider))).toEqual({});

    // A task event that carries only the task's id is still about its candidate.
    const [task] = await db
      .insert(tasks)
      .values({ workspaceId: fx.workspaceId, title: "Call", candidateId, ownerId: ids.teammate, createdById: ids.teammate })
      .returning({ id: tasks.id });
    const eventId = randomUUID();
    await notifyInboxEvent(fx.workspaceId, "task.created", { task: { id: task!.id } }, undefined, eventId);
    const told = await db
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(eq(notifications.dedupeKey, `event:${eventId}`));
    expect(told.map((row) => row.userId)).toContain(ids.owner);
    expect(told.map((row) => row.userId)).not.toContain(ids.outsider);
  });

  it("asks again before a queued team email leaves", async () => {
    const { applicationId } = await add();
    const leaver = await addMember("recruiter");
    const row = {
      workspaceId: fx.workspaceId,
      kind: "application.received.recruiter",
      payload: { ownerEmail: emails.get(leaver)!, applicationId },
    };
    const allowed = () => mayStillEmailMember(row);
    expect(await allowed()).toBe(true);
    await db.update(member).set({ role: "nothing" }).where(eq(member.userId, leaver));
    expect(await allowed()).toBe(false);
    await db.update(member).set({ role: "recruiter", status: "suspended" }).where(eq(member.userId, leaver));
    expect(await allowed()).toBe(false);
    await db.delete(member).where(eq(member.userId, leaver));
    expect(await allowed()).toBe(false);
    expect(await mayStillEmailMember({ ...row, workspaceId: other.workspaceId })).toBe(false);
  });

  it("cancels a queued team email whose member has left, at delivery", async () => {
    const { applicationId } = await add();
    const leaver = await addMember("recruiter");
    const id = await enqueueEmailOutbox(
      fx.workspaceId,
      "application.received.recruiter",
      { ownerEmail: emails.get(leaver)!, applicationId },
      `test:${randomUUID()}`,
    );
    await db.delete(member).where(eq(member.userId, leaver));
    await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
    expect(row).toMatchObject({ status: "cancelled", sentAt: null });
  });

  it("queues batch and digest choices, once per member", async () => {
    const { applicationId } = await add();
    as(ids.teammate);
    await updateMyNotificationPreferences({ categories: { new_applications: { email: "digest" } } });
    as(ids.admin, "admin");
    await updateMyNotificationPreferences({ categories: { new_applications: { email: "batch" } } });
    const dedupeKey = `test:${randomUUID()}`;
    const input: NotifyInput = {
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event: newApplication(applicationId),
      notificationType: "application.created",
      dedupeKey,
      href: "/dashboard",
      teamEmail: { kind: "application.received.recruiter", payload: (to) => ({ ownerEmail: to.email }) },
      // A time of this test's own, with a scheduler seen just then.
      now: new Date(Date.now() + 20 * 86_400_000),
    };
    const runId = randomUUID();
    await db
      .insert(cronRuns)
      .values({ job: "team-digests", runId, status: "succeeded", durationMs: 1, counters: {}, createdAt: input.now });
    await Promise.all(Array.from({ length: 5 }, () => notify(input)));
    const queued = await db
      .select({ userId: teamEmailQueue.userId, mode: teamEmailQueue.mode, outboxId: teamEmailQueue.outboxId })
      .from(teamEmailQueue)
      .where(eq(teamEmailQueue.workspaceId, fx.workspaceId));
    await db.delete(cronRuns).where(eq(cronRuns.runId, runId));
    expect(queued.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
      [
        { userId: ids.admin, mode: "batch", outboxId: null },
        { userId: ids.teammate, mode: "digest", outboxId: null },
      ].sort((a, b) => a.userId.localeCompare(b.userId)),
    );
    expect(await db.$count(emailOutbox, sql`${emailOutbox.dedupeKey} like ${`${dedupeKey}%`}`)).toBe(0);
  });

  it("tells each member once about a bulk operation that names one key", async () => {
    const added = [await add(), await add(), await add()];
    const dedupeKey = `bulk:${randomUUID()}`;
    const { created } = await notifyMany(
      added.map(({ applicationId }) => ({
        workspaceId: fx.workspaceId,
        actorUserId: null,
        surface: "system" as const,
        event: newApplication(applicationId),
        notificationType: "application.created",
        dedupeKey,
        href: "/dashboard",
      })),
    );
    expect(created).toBe(3);
  });

  it("asks as many queries for 200 members as for three", async () => {
    const added = [await add(), await add(), await add()];
    let queries = 0;
    const counting = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== "function") return value;
        if (["select", "selectDistinct", "execute", "insert"].includes(String(property))) {
          return (...args: unknown[]) => {
            queries++;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return value.bind(target);
      },
    });
    const run = async () => {
      queries = 0;
      const { decisions } = await notifyMany(
        added.map(({ applicationId }) => ({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          surface: "system" as const,
          event: newApplication(applicationId),
          notificationType: "application.created",
          dedupeKey: `count:${randomUUID()}`,
          href: "/dashboard",
        })),
        counting,
      );
      return { queries, members: decisions[0]!.team.length };
    };
    const few = await run();
    const crowd: string[] = [];
    for (let index = 0; index < 200; index++) crowd.push(`crowd-${randomUUID()}`);
    users.push(...crowd);
    await db.insert(user).values(
      crowd.map((id) => ({ id, name: id, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() })),
    );
    await db.insert(member).values(
      crowd.map((id) => ({ id, organizationId: fx.workspaceId, userId: id, role: "recruiter", createdAt: new Date() })),
    );
    await db.insert(jobHiringTeam).values(
      crowd.map((userId) => ({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId })),
    );
    const many = await run();
    await db.delete(member).where(and(eq(member.organizationId, fx.workspaceId), inArray(member.userId, crowd)));
    expect(many.members).toBe(few.members + 200);
    expect(many.queries).toBe(few.queries);
  });
});
