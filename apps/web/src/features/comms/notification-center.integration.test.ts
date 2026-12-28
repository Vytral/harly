import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";

import {
  applications,
  candidates,
  cronRuns,
  customRoles,
  db,
  jobHiringTeam,
  jobs,
  notificationPreferences,
  notifications,
  subscriptions,
  workspaceSettings,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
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
    membership: { id: "m", role: session.roleKey },
    role: session.roleKey,
    roleKey: session.roleKey,
  })),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", async () => {
  const { translatorFor } = await import("@/i18n/translator");
  return { getTranslations: async (namespace: string) => translatorFor("en", namespace as never) };
});
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));

import { commsLifecycle } from "@/features/candidates/lifecycle/comms";
import {
  deleteNotification,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/features/notifications/actions";
import {
  getUnreadNotificationCount,
  listNotifications,
  listNotificationsPage,
} from "@/features/notifications/data";

import { decide } from "./decide";
import { getFollowState } from "./follow";
import { getMyNotificationScreen } from "./preference-screen";
import { setSubscription, updateMyNotificationPreferences } from "./preferences";
import { getTeamNotificationDefaults, saveTeamNotificationDefaults } from "./team-defaults";

const HIDDEN = "A notice about a record you can no longer open";

describe.skipIf(!runPipelineIntegration)("notification screens (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  let owner = "";
  let recruiter = "";
  let limited = "";

  async function join(role: string, workspaceId = fx.workspaceId) {
    const id = await addMember(workspaceId, role);
    users.push(id);
    return id;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "limited",
      name: "Limited",
      permissions: ["jobs:view", "candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    owner = await join("owner");
    recruiter = await join("recruiter");
    limited = await join("limited");
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });
  beforeEach(async () => {
    for (const table of [notifications, subscriptions, notificationPreferences, jobHiringTeam]) {
      await db.delete(table).where(eq(table.workspaceId, fx.workspaceId));
    }
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await db.delete(notifications).where(eq(notifications.workspaceId, other.workspaceId));
  });

  const as = (userId: string, roleKey: string, workspaceId = fx.workspaceId) =>
    Object.assign(session, { workspaceId, userId, roleKey });
  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const onTeam = (userId: string) =>
    db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId });

  async function notice(
    userId: string,
    values: Partial<typeof notifications.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(notifications)
      .values({
        workspaceId: fx.workspaceId,
        userId,
        type: "application.created",
        title: "Secret Name applied",
        body: "Secret detail",
        dedupeKey: randomUUID(),
        ...values,
      })
      .returning();
    return row!.id;
  }
  const about = (candidateId: string) => ({ href: `/dashboard/candidates/${candidateId}` });
  const titles = async () => (await listNotifications()).map((item) => item.title);
  const unread = async (userId: string) =>
    db.$count(notifications, and(eq(notifications.userId, userId), isNull(notifications.readAt)));

  it("stores nothing when the screens are only opened, so no choice stays 0.6.4", async () => {
    as(owner, "owner");
    const screen = await getMyNotificationScreen();
    await getTeamNotificationDefaults();
    expect(screen.preferences.categories).toEqual({});
    expect(screen.fallbackZone).toEqual({ timeZone: "UTC", from: "utc" });
    expect(await db.$count(notificationPreferences, eq(notificationPreferences.userId, owner))).toBe(0);
    expect(
      await db.$count(workspaceSettings, eq(workspaceSettings.organizationId, fx.workspaceId)),
    ).toBe(0);
  });

  it("says when the scheduler has never run, stopped, or runs", async () => {
    as(owner, "owner");
    await db.delete(cronRuns).where(eq(cronRuns.job, "team-digests"));
    expect((await getMyNotificationScreen()).delivery).toEqual({ scheduled: false, everScheduled: false });
    const run = (createdAt: Date) =>
      db.insert(cronRuns).values({ job: "team-digests", runId: randomUUID(), status: "succeeded", durationMs: 1, createdAt });
    await run(new Date(Date.now() - 3_600_000));
    expect((await getMyNotificationScreen()).delivery).toEqual({ scheduled: false, everScheduled: true });
    await run(new Date());
    expect((await getMyNotificationScreen()).delivery).toEqual({ scheduled: true, everScheduled: true });
  });

  it("lets only settings:edit set team defaults, without overriding a member's own choice", async () => {
    await onTeam(recruiter);
    as(recruiter, "recruiter");
    await expect(getTeamNotificationDefaults()).rejects.toThrow();
    await expect(
      saveTeamNotificationDefaults({ from: {}, to: { new_applications: { email: "off" } } }),
    ).rejects.toThrow();
    await updateMyNotificationPreferences({ categories: { new_applications: { email: "digest" } } });

    as(owner, "owner");
    const to = { new_applications: { email: "off" as const } };
    expect(await saveTeamNotificationDefaults({ from: {}, to })).toEqual({ ok: true, categories: to });
    // Somebody else's save since this form was loaded is not overwritten.
    expect(await saveTeamNotificationDefaults({ from: {}, to: {} })).toEqual({ ok: false, categories: to });
    await expect(
      saveTeamNotificationDefaults({ from: to, to: { delivery_privacy: { inApp: false } } }),
    ).rejects.toMatchObject({ status: 422 });

    const { applicationId } = await add();
    const decision = await decide({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "application.new", applicationId },
    });
    expect(decision.team.find((row) => row.userId === recruiter)?.email.mode).toBe("digest");
    // The other workspace is untouched.
    expect(
      await db.$count(workspaceSettings, eq(workspaceSettings.organizationId, other.workspaceId)),
    ).toBe(0);
    // Back to nothing is NULL, the built-in rules.
    await saveTeamNotificationDefaults({ from: to, to: {} });
    const [row] = await db
      .select({ value: workspaceSettings.teamNotificationDefaults })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    expect(row!.value).toBeNull();
  });

  it("follows and mutes, explains why notices arrive, and refuses what cannot be followed", async () => {
    const { candidateId, applicationId } = await add();
    await onTeam(recruiter);
    await db.update(applications).set({ ownerId: recruiter }).where(eq(applications.id, applicationId));
    as(recruiter, "recruiter");
    expect(await getFollowState({ candidateId })).toEqual({ state: null, because: "owner", fromJob: null });
    expect(await getFollowState({ jobId: fx.jobId })).toEqual({ state: null, because: "team", fromJob: null });
    await setSubscription({ jobId: fx.jobId, state: "muted" });
    expect(await getFollowState({ candidateId })).toMatchObject({ state: null, fromJob: "muted" });
    await setSubscription({ candidateId, state: "following" });
    expect(await getFollowState({ candidateId })).toMatchObject({ state: "following", fromJob: null });

    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, candidateId));
    await expect(setSubscription({ candidateId, state: "muted" })).rejects.toMatchObject({ status: 404 });
    await db.update(jobs).set({ deletedAt: new Date() }).where(eq(jobs.id, fx.jobId));
    await expect(setSubscription({ jobId: fx.jobId, state: "following" })).rejects.toThrow("Job not found.");
    // Forgetting a choice always works.
    await setSubscription({ candidateId, state: null });
    await db.update(jobs).set({ deletedAt: null }).where(eq(jobs.id, fx.jobId));

    as(limited, "limited");
    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.workspaceId, fx.workspaceId));
    await expect(getFollowState({ jobId: fx.jobId })).rejects.toThrow();
    await expect(getFollowState({ candidateId })).rejects.toThrow();
  });

  it("never names a record the reader lost, deleted or anonymized", async () => {
    const { candidateId, applicationId } = await add();
    await onTeam(limited);
    as(limited, "limited");
    await notice(limited, about(candidateId));
    expect(await titles()).toEqual(["Secret Name applied"]);

    // Following is not access.
    await setSubscription({ candidateId, state: "following" });
    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.workspaceId, fx.workspaceId));
    const [lost] = await listNotifications();
    expect(lost).toMatchObject({ title: HIDDEN, body: null, href: null, actorName: null });
    const decision = await decide({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "application.new", applicationId },
    });
    expect(decision.team.map((row) => row.userId)).not.toContain(limited);

    as(owner, "owner");
    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    await notice(owner, about(candidateId));
    for (const gone of [{ deletedAt: new Date() }, { anonymizedAt: new Date() }]) {
      await db.update(candidates).set(gone).where(eq(candidates.id, candidateId));
      expect(await titles()).toEqual([HIDDEN]);
      await db.update(candidates).set({ deletedAt: null, anonymizedAt: null }).where(eq(candidates.id, candidateId));
    }
    // Merged away: the survivor decides.
    const survivor = await add();
    await db
      .update(candidates)
      .set({ mergedIntoId: survivor.candidateId, deletedAt: new Date() })
      .where(eq(candidates.id, candidateId));
    expect(await titles()).toEqual(["Secret Name applied"]);
  });

  it("judges ids kept outside the link: tasks, applications, another workspace, addresses", async () => {
    const foreign = await other.addApplication({ stageId: other.stages.screening!.id });
    const { candidateId } = await add();
    as(owner, "owner");
    await notice(owner, about(foreign.candidateId));
    await notice(owner, { type: "task.assigned", href: "/dashboard/tasks", dedupeKey: `task-assigned:${randomUUID()}` });
    await notice(owner, { href: null, metadata: { applicationId: randomUUID() } });
    await notice(owner, {
      type: "email.bounced",
      href: "/settings/email",
      metadata: { copy: { key: "emailBounced", values: { recipient: "erased@example.test" } } },
    });
    expect(await titles()).toEqual([HIDDEN, HIDDEN, HIDDEN, HIDDEN]);

    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    const [person] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, candidateId));
    const delivery = {
      type: "email.bounced",
      href: "/settings/email",
      metadata: { copy: { key: "emailBounced", values: { recipient: person!.email } } },
    };
    await notice(owner, delivery);
    await notice(owner, { href: null, title: "Weekly report", metadata: null });
    expect(await titles()).toContain("Weekly report");
    expect(await titles()).not.toContain(HIDDEN);
  });

  it("deletes the delivery notices that quote an erased or anonymized address", async () => {
    const values = (recipient: string) => ({
      type: "email.failed",
      metadata: { copy: { key: "emailDeliveryFailed", values: { recipient } } },
    });
    await notice(owner, values("Gone@Example.test"));
    const kept = await notice(owner, values("stays@example.test"));
    for (const run of [commsLifecycle.anonymize!, commsLifecycle.erase! as never]) {
      await db.transaction((tx) =>
        (run as NonNullable<typeof commsLifecycle.anonymize>)({
          tx,
          workspaceId: fx.workspaceId,
          candidateId: randomUUID(),
          applicationIds: [],
          addresses: ["gone@example.test"],
          relatedIds: [randomUUID()],
          payloads: { workflowRuns: [randomUUID()] },
        } as never),
      );
      const left = await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
      expect(left.map((row) => row.id)).toEqual([kept]);
    }
  });

  it("pages by keyset, filters, and only ever reads the member's own in their workspace", async () => {
    const at = new Date("2026-01-01T10:00:00Z");
    // One timestamp for all: the id has to break the tie without skipping.
    for (let i = 0; i < 65; i += 1) {
      await notice(owner, { title: `n${i}`, createdAt: at, type: i < 3 ? "note.mentioned" : "bulk.completed", readAt: i < 10 ? at : null });
    }
    await notice(recruiter, { title: "theirs" });
    await db.insert(notifications).values({ workspaceId: other.workspaceId, userId: owner, type: "bulk.completed", title: "elsewhere" });

    as(owner, "owner");
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listNotificationsPage({ cursor });
      seen.push(...page.items.map((item) => item.title));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(65);
    expect(seen).not.toContain("theirs");
    expect(seen).not.toContain("elsewhere");
    expect((await listNotificationsPage({ filter: "mentions" })).items).toHaveLength(3);
    expect((await listNotificationsPage({ filter: "unread" })).items.every((item) => !item.read)).toBe(true);
    expect((await listNotificationsPage({ cursor: "junk" })).items).toEqual([]);
    expect(await getUnreadNotificationCount()).toBe(55);
  });

  it("marks all read up to what was on screen, safely twice, and never another person's", async () => {
    const old = await notice(owner, { createdAt: new Date("2026-01-01T10:00:00Z") });
    const seen = await notice(owner, { createdAt: new Date("2026-01-02T10:00:00Z") });
    const theirs = await notice(recruiter);
    await db.insert(notifications).values({ workspaceId: other.workspaceId, userId: owner, type: "bulk.completed", title: "elsewhere" });
    as(owner, "owner");
    // Arrives after the list was loaded.
    const later = await notice(owner, { createdAt: new Date("2026-01-03T10:00:00Z") });

    await markNotificationRead({ notificationId: theirs });
    await deleteNotification({ notificationId: theirs });
    // Someone else's notice is no mark to measure from.
    await markAllNotificationsRead({ until: theirs });
    expect(await unread(recruiter)).toBe(1);
    expect(await unread(owner)).toBe(4);

    await Promise.all([markAllNotificationsRead({ until: seen }), markAllNotificationsRead({ until: seen })]);
    const rows = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, owner), eq(notifications.workspaceId, fx.workspaceId), isNull(notifications.readAt)));
    expect(rows.map((row) => row.id)).toEqual([later]);
    expect(rows.map((row) => row.id)).not.toContain(old);
    expect(await db.$count(notifications, and(eq(notifications.workspaceId, other.workspaceId), isNull(notifications.readAt)))).toBe(1);
    expect(await unread(recruiter)).toBe(1);
  });

  it("names no candidate in the bell or the list while reviewing without names", async () => {
    as(owner, "owner");
    const { candidateId, applicationId } = await add();
    const [person] = await db
      .update(candidates)
      .set({ firstName: "Marisol", lastName: "Quintero", email: "marisol@example.test" })
      .where(eq(candidates.id, candidateId))
      .returning({ email: candidates.email });
    await notice(owner, {
      ...about(candidateId),
      title: "Marisol Quintero applied",
      body: "Marisol attached a resume",
      metadata: { applicationId, copy: { key: "candidateApplied", values: { candidateName: "Marisol Quintero" } } },
    });
    await notice(owner, {
      type: "email.bounced",
      title: `Email to ${person!.email} bounced`,
      body: null,
      metadata: { copy: { key: "emailBounced", values: { recipient: person!.email } } },
    });
    await notice(owner, {
      type: "job.published",
      title: "Product Engineer published",
      body: null,
      metadata: { jobId: fx.jobId, copy: { key: "jobPublishedNamed", values: { jobTitle: "Marisol studio" } } },
    });

    const everything = async () =>
      JSON.stringify([await listNotifications(), (await listNotificationsPage({})).items]);
    expect(await everything()).toContain("Marisol Quintero");

    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiResumeAnonymization: true });
    const items = await listNotifications();
    expect(items.map((item) => item.title).sort()).toEqual(
      [
        "Email to [name hidden] bounced",
        // Names nobody: a job title is left as it is.
        "Marisol studio published",
        "[name hidden] applied",
      ].sort(),
    );
    const text = (await everything()).replaceAll("Marisol studio", "");
    expect(text).not.toMatch(/marisol|quintero/i);
    expect((await listNotificationsPage({ filter: "unread" })).items).toHaveLength(3);
  });

});
