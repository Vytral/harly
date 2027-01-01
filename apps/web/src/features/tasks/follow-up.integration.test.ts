import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  applications,
  candidatePortalNotifications,
  db,
  domainEventOutbox,
  emailOutbox,
  jobHiringTeam,
  notificationPreferences,
  notifications,
  organization,
  tasks,
  applicationStageHistory,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { transitionApplications } from "@/features/applications/transitions";
import { onInboundCandidateMessage, type InboundCandidateMessage } from "@/features/candidate-messages/inbound";
import { mergeCandidates } from "@/features/candidates/merge";
import { anonymizeCandidateForRetention } from "@/features/candidates/retention";
import { getNoMovement } from "@/features/dashboard/no-movement";
import type { CandidateFilter } from "@/features/filters/candidate-filter";
import { listCandidateIds } from "@/features/filters/candidate-page";
import { resolveActorAccess } from "@/features/workspaces/actor-access";

import { notifyDueTasks } from "./due-reminders";
import { ownerTodaySql } from "./follow-up-sql";
import { closeFollowUps, getFollowUpState, listFollowUps, setFollowUp } from "./follow-up";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!runPipelineIntegration)("follow-ups", () => {
  let fx: PipelineFixture;
  let owner: string;
  let recruiter: string;
  let outsider: string;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    owner = await addMember(fx.workspaceId, "owner", "owner");
    recruiter = await addMember(fx.workspaceId, "recruiter");
    outsider = await addMember(fx.workspaceId, "interviewer");
    users.push(owner, recruiter, outsider);
  });
  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  const actor = async (userId = owner) => (await resolveActorAccess(fx.workspaceId, userId))!;

  async function application() {
    return fx.addApplication({ stageId: fx.stages.screening!.id });
  }
  async function set(applicationId: string, input: Partial<Parameters<typeof setFollowUp>[1]> = {}) {
    return setFollowUp(await actor(), { applicationId, dueDate: day(5), wakeOnReply: true, ...input });
  }
  const task = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
  const notices = (taskId: string) =>
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "task.due")))
      .then((rows) => rows.filter((row) => (row.metadata as { taskId?: string }).taskId === taskId));
  const reply = (input: Partial<InboundCandidateMessage> & { candidateId: string }) =>
    db.transaction((tx) =>
      onInboundCandidateMessage(
        {
          workspaceId: fx.workspaceId,
          threadId: randomUUID(),
          messageId: randomUUID(),
          channel: "portal",
          receivedAt: new Date(),
          ...input,
        },
        tx,
      ),
    );
  const transition = (applicationId: string, value: Parameters<typeof transitionApplications>[0]["transition"]) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: value,
    });

  it("keeps one open follow-up per application and owner, and repeating changes nothing", async () => {
    const { applicationId } = await application();
    const first = await set(applicationId, { note: "Ask about notice period" });
    const again = await set(applicationId, { note: "Ask about notice period" });
    const moved = await set(applicationId, { dueDate: day(9), wakeOnReply: false });
    const other = await set(applicationId, { ownerId: recruiter });

    expect([first.created, again.created, again.changed, moved.created, moved.changed]).toEqual([true, false, false, false, true]);
    expect(moved.followUp.id).toBe(first.followUp.id);
    expect(other.followUp.id).not.toBe(first.followUp.id);
    expect(await listFollowUps(await actor(), applicationId)).toHaveLength(2);
  });

  it("serializes two windows setting it at once", async () => {
    const { applicationId } = await application();
    const results = await Promise.all([set(applicationId, { dueDate: day(2) }), set(applicationId, { dueDate: day(3) })]);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await listFollowUps(await actor(), applicationId)).toHaveLength(1);
  });

  it("refuses people without access, another workspace, past dates and closed applications", async () => {
    const { applicationId } = await application();
    const other = await createPipelineFixture();
    try {
      const stranger = await addMember(other.workspaceId, "owner", "stranger");
      users.push(stranger);
      const foreign = (await resolveActorAccess(other.workspaceId, stranger))!;
      await expect(setFollowUp(foreign, { applicationId, dueDate: day(1) })).rejects.toMatchObject({ key: "notFound" });
      await expect(set(applicationId, { ownerId: stranger })).rejects.toMatchObject({ key: "ownerNoAccess" });
      expect(await listFollowUps(foreign, applicationId)).toEqual([]);
    } finally {
      await other.cleanup();
    }
    // An interviewer only reaches assigned jobs: not this one, until they join its team.
    await expect(set(applicationId, { ownerId: outsider })).rejects.toMatchObject({ key: "ownerNoAccess" });
    await expect(setFollowUp(await actor(outsider), { applicationId, dueDate: day(1) })).rejects.toThrow();
    await expect(set(applicationId, { dueDate: day(-3) })).rejects.toMatchObject({ key: "pastDate" });
    await transition(applicationId, { kind: "withdraw" });
    await expect(set(applicationId)).rejects.toMatchObject({ key: "closed" });
    expect(await getFollowUpState(await actor(), applicationId)).toEqual({ status: "closed" });
  });

  it("hides an application from No movement until due, by the owner's calendar", async () => {
    const { applicationId } = await application();
    await db
      .update(applicationStageHistory)
      .set({ createdAt: new Date(Date.now() - 60 * 86_400_000) })
      .where(eq(applicationStageHistory.applicationId, applicationId));
    const listed = async () =>
      (await getNoMovement(await actor(), {})).items.some((item) => item.applicationId === applicationId);
    // "No movement" is mine: owned by me.
    await db.update(applications).set({ ownerId: owner }).where(eq(applications.id, applicationId));
    expect(await listed()).toBe(true);
    const { followUp } = await set(applicationId);
    expect(await listed()).toBe(false);
    await db.update(tasks).set({ dueDate: new Date(`${day(-2)}T00:00:00Z`) }).where(eq(tasks.id, followUp.id));
    expect(await listed()).toBe(true);

    // Far ahead of UTC its day has come before it has far behind.
    const due = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(new Date());
    await db.update(tasks).set({ dueDate: new Date(`${due}T00:00:00Z`) }).where(eq(tasks.id, followUp.id));
    const zone = (timezone: string) =>
      db
        .insert(notificationPreferences)
        .values({ workspaceId: fx.workspaceId, userId: owner, timezone })
        .onConflictDoUpdate({
          target: [notificationPreferences.workspaceId, notificationPreferences.userId],
          set: { timezone },
        });
    await zone("Pacific/Kiritimati");
    expect(await listed()).toBe(true);
    await zone("Pacific/Pago_Pago");
    expect(await listed()).toBe(false);
    await notifyDueTasks();
    expect(await notices(followUp.id)).toHaveLength(0);
    await zone("Pacific/Kiritimati");
    await notifyDueTasks();
    await notifyDueTasks();
    expect(await notices(followUp.id)).toHaveLength(1);
    // A zone Postgres does not know falls back instead of failing the list.
    await zone("Not/AZone");
    await expect(listed()).resolves.toBeTypeOf("boolean");
    await db.delete(notificationPreferences).where(eq(notificationPreferences.workspaceId, fx.workspaceId));
  });

  it("reads the owner's day across a clock change", async () => {
    await db
      .insert(notificationPreferences)
      .values({ workspaceId: fx.workspaceId, userId: owner, timezone: "Europe/Madrid" });
    const todayAt = async (at: string) => {
      const [row] = await db
        .select({ day: sql<string>`${ownerTodaySql(fx.workspaceId, owner, new Date(at))}::text` })
        .from(organization)
        .where(eq(organization.id, fx.workspaceId));
      return row!.day;
    };
    // 22:30 UTC is past midnight in summer time (UTC+2) and before it in winter time.
    expect(await todayAt("2027-03-29T22:30:00Z")).toBe("2027-03-30");
    expect(await todayAt("2027-11-01T22:30:00Z")).toBe("2027-11-01");
    await db.delete(notificationPreferences).where(eq(notificationPreferences.workspaceId, fx.workspaceId));
  });

  it("is what the directory filters read", async () => {
    const { applicationId, candidateId } = await application();
    await db
      .update(applicationStageHistory)
      .set({ createdAt: new Date(Date.now() - 60 * 86_400_000) })
      .where(eq(applicationStageHistory.applicationId, applicationId));
    const matches = async (filter: CandidateFilter) =>
      (await listCandidateIds(await actor(), filter, { max: 500 })).some((row) => row.candidateId === candidateId);
    expect(await matches({ stalled: true })).toBe(true);
    const { followUp } = await set(applicationId);
    expect(await matches({ stalled: true })).toBe(false);
    expect(await matches({ followUp: "due" })).toBe(false);
    expect(await matches({ followUp: "set" })).toBe(true);
    await db.update(tasks).set({ dueDate: new Date(`${day(-2)}T00:00:00Z`) }).where(eq(tasks.id, followUp.id));
    expect(await matches({ followUp: "due" })).toBe(true);
  });

  it("wakes once on a reply, however often it is delivered, and notifies only the owner", async () => {
    const { applicationId, candidateId } = await application();
    const { followUp } = await set(applicationId, { ownerId: recruiter });

    await reply({ candidateId, applicationId, automatic: true });
    await reply({ candidateId, applicationId, receivedAt: new Date(Date.now() - 3 * 86_400_000) });
    await reply({ candidateId, applicationId: (await application()).applicationId });
    expect((await task(followUp.id)).wakeOn).toBe("candidate_reply");
    expect(await notices(followUp.id)).toHaveLength(0);

    const message = { candidateId, applicationId: null, messageId: randomUUID() };
    await Promise.all([reply(message), reply(message)]);
    await reply({ candidateId, applicationId });

    const woken = await task(followUp.id);
    expect(woken.wakeOn).toBeNull();
    expect(woken.dueDate!.toISOString().slice(0, 10)).toBe(day(0));
    await notifyDueTasks();
    expect((await notices(followUp.id)).map((row) => row.userId)).toEqual([recruiter]);
  });

  it("keeps the candidate's message when a handler fails, and undoes only the handler", async () => {
    const { applicationId, candidateId } = await application();
    const { followUp } = await set(applicationId);
    const { inboundMessageHandlers } = await import("@/features/candidate-messages/handlers");
    const wake = inboundMessageHandlers.find((handler) => handler.name === "follow-up-wake");
    const original = wake!.inTransaction!;
    const failing = vi.spyOn(wake!, "inTransaction").mockImplementationOnce(async (tx, message) => {
      await original.call(wake, tx, message);
      await tx.execute(sql`select 1 / 0`);
    });
    const marker = randomUUID();
    await db.transaction(async (tx) => {
      await onInboundCandidateMessage(
        { workspaceId: fx.workspaceId, candidateId, applicationId, threadId: randomUUID(), messageId: randomUUID(), channel: "portal", receivedAt: new Date() },
        tx,
      );
      // Stands for the rest of the transaction that stores the message.
      await tx.update(tasks).set({ description: marker }).where(eq(tasks.id, followUp.id));
    });
    failing.mockRestore();
    expect(await task(followUp.id)).toMatchObject({ description: marker, wakeOn: "candidate_reply" });
    expect(await notices(followUp.id)).toEqual([]);
  });

  it("tells someone who lost access nothing", async () => {
    const { applicationId, candidateId } = await application();
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: outsider, role: "interviewer" });
    const { followUp } = await set(applicationId, { ownerId: outsider });
    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.userId, outsider));
    await reply({ candidateId, applicationId });
    expect(await notices(followUp.id)).toHaveLength(0);
  });

  it("a finished follow-up is not woken, whichever commits first", async () => {
    const { applicationId, candidateId } = await application();
    const { followUp } = await set(applicationId);
    const finish = async () =>
      closeFollowUps(await actor(), { applicationId, taskId: followUp.id, outcome: "completed" });
    await Promise.all([finish(), reply({ candidateId, applicationId })]);
    expect((await task(followUp.id)).status).toBe("completed");
    await expect(finish()).resolves.toEqual({ closed: 0 });
  });

  it("closing cancels it and undoing restores it, without telling the candidate", async () => {
    const { applicationId, candidateId } = await application();
    const { followUp } = await set(applicationId, { note: "Private" });
    const done = await set(applicationId, { ownerId: recruiter });
    await closeFollowUps(await actor(), { applicationId, taskId: done.followUp.id, outcome: "canceled" });
    const candidateFacing = async () => [
      (await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).length,
      (await db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, candidateId))).length,
    ];
    expect(await candidateFacing()).toEqual([0, 0]);
    const events = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
    // The reminders above report what fell due (`task.due`); closing and undoing report nothing.
    expect(events.filter((event) => event.eventName.startsWith("task.") && event.eventName !== "task.due")).toEqual([]);

    await transition(applicationId, { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } });
    expect((await task(followUp.id)).status).toBe("canceled");
    await reply({ candidateId, applicationId });
    expect(await notices(followUp.id)).toHaveLength(0);

    await transition(applicationId, { kind: "reactivate", sendEmail: false });
    expect(await task(followUp.id)).toMatchObject({ status: "pending", completedAt: null, wakeOn: "candidate_reply" });
    // One removed by hand stays removed.
    expect((await task(done.followUp.id)).status).toBe("canceled");
  });

  it("follows the person through a merge and is closed by anonymization", async () => {
    const source = await application();
    const second = await fx.addJob();
    const survivor = await fx.addApplication({ stageId: second.stages.screening!.id, jobId: second.jobId });
    const { followUp } = await set(source.applicationId, { note: "Call Ada" });
    await mergeCandidates({
      workspaceId: fx.workspaceId,
      actorUserId: owner,
      survivorId: survivor.candidateId,
      duplicateId: source.candidateId,
    });
    expect(await task(followUp.id)).toMatchObject({ candidateId: survivor.candidateId, status: "pending" });
    await reply({ candidateId: survivor.candidateId, applicationId: source.applicationId });
    expect((await task(followUp.id)).wakeOn).toBeNull();

    await transition(source.applicationId, { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } });
    await transition(survivor.applicationId, { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } });
    const open = await application();
    const kept = await set(open.applicationId, { note: "Call Ada" });
    await transition(open.applicationId, { kind: "withdraw" });
    // Reopened by hand from Tasks: still open on a closed application.
    await db.update(tasks).set({ status: "pending", completedAt: null }).where(eq(tasks.id, kept.followUp.id));
    await anonymizeCandidateForRetention(open.candidateId, fx.workspaceId, 0);
    const redacted = await task(kept.followUp.id);
    expect(redacted.description).toBeNull();
    expect(redacted.status).toBe("canceled");
  });
});
