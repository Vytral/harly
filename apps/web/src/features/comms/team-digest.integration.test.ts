import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { NextRequest } from "next/server";

import {
  candidateNotes,
  candidates,
  cronRuns,
  customRoles,
  db,
  emailOutbox,
  emailSuppressions,
  member,
  notificationPreferences,
  notifications,
  subscriptions,
  teamEmailQueue,
  user,
  workspaceSettings,
} from "@harly/db";
import { renderEmailText } from "@harly/emails";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: mocks.send,
}));

import { POST as teamDigests } from "@/app/api/cron/team-digests/route";
import { processEmailOutbox } from "@/lib/email/outbox-processor";

import { canHoldTeamEmail, teamEmailDeliveryStatus } from "./delivery-status";
import { flushTeamEmails as flushEveryWorkspace } from "./digest";
import { enqueueTeamEmail } from "./enqueue-team-email";
import { notify } from "./notify";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe.skipIf(!runPipelineIntegration)("team batches and digests (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  const beats: string[] = [];

  async function addMember(workspaceId: string, role = "recruiter", id = `digest-${randomUUID()}`) {
    if (!users.includes(id)) {
      users.push(id);
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: workspaceId,
      userId: id,
      role,
      createdAt: new Date(),
    });
    return id;
  }

  /** The scheduler was seen at `at`. */
  async function beat(at = new Date(), job = "team-digests") {
    const runId = randomUUID();
    beats.push(runId);
    await db
      .insert(cronRuns)
      .values({ job, runId, status: "succeeded", durationMs: 1, counters: {}, createdAt: at });
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    // The author of the mentions below.
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "recruiter",
      createdAt: new Date(),
    });
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "nothing",
      name: "Nothing",
      permissions: [],
      scope: {},
    });
  });
  afterAll(async () => {
    if (beats.length) await db.delete(cronRuns).where(inArray(cronRuns.runId, beats));
    await fx?.cleanup();
    await other?.cleanup();
    for (const id of users) await db.delete(user).where(eq(user.id, id));
  });
  beforeEach(async () => {
    mocks.send.mockReset();
    mocks.send.mockImplementation(async () => ({ messageId: randomUUID() }));
    for (const { workspaceId } of [fx, other]) {
      await db.delete(teamEmailQueue).where(eq(teamEmailQueue.workspaceId, workspaceId));
      await db.delete(emailOutbox).where(eq(emailOutbox.workspaceId, workspaceId));
      await db.delete(subscriptions).where(eq(subscriptions.workspaceId, workspaceId));
      await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
      await db
        .delete(notificationPreferences)
        .where(eq(notificationPreferences.workspaceId, workspaceId));
    }
    await beat();
  });

  const prefer = (
    userId: string,
    values: Partial<typeof notificationPreferences.$inferInsert>,
    workspaceId = fx.workspaceId,
  ) => db.insert(notificationPreferences).values({ workspaceId, userId, ...values });

  const add = (of = fx) => of.addApplication({ stageId: of.stages.screening!.id });
  const named = (candidateId: string, firstName: string) =>
    db.update(candidates).set({ firstName, lastName: "Sample" }).where(eq(candidates.id, candidateId));

  /** A new application, emailed to `userId` as their preference says. */
  async function applicationFor(userId: string, firstName = "Ana", of = fx, now = new Date()) {
    const application = await add(of);
    await named(application.candidateId, firstName);
    const outboxId = await enqueueTeamEmail({
      workspaceId: of.workspaceId,
      userId,
      mode: "batch",
      kind: "application.received.recruiter",
      payload: { ownerEmail: `${userId}@example.test` },
      about: { type: "application.created", applicationId: application.applicationId },
      dedupeKey: `new:${application.applicationId}:${userId}`,
      now,
    });
    expect(outboxId).toBeNull();
    return application;
  }

  const queue = (workspaceId = fx.workspaceId) =>
    db
      .select()
      .from(teamEmailQueue)
      .where(eq(teamEmailQueue.workspaceId, workspaceId))
      .orderBy(asc(teamEmailQueue.id));
  const outbox = (workspaceId = fx.workspaceId) =>
    db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, workspaceId));
  /** The job serves every workspace of the database, other suites' included: only ours count here. */
  async function flushTeamEmails(input: Parameters<typeof flushEveryWorkspace>[0]) {
    const result = await flushEveryWorkspace(input);
    if (result.outboxIds.length === 0) return result;
    const rows = await db
      .select({ id: emailOutbox.id, workspaceId: emailOutbox.workspaceId })
      .from(emailOutbox)
      .where(inArray(emailOutbox.id, result.outboxIds));
    const ours = new Set(rows.filter((row) => [fx.workspaceId, other.workspaceId].includes(row.workspaceId)).map((row) => row.id));
    return { ...result, outboxIds: result.outboxIds.filter((id) => ours.has(id)) };
  }
  const flush = (ms: number) => flushTeamEmails({ now: new Date(Date.now() + ms) });

  /** Flush and deliver; what reached the provider. */
  async function deliver(ms = 61 * 60_000) {
    const { outboxIds } = await flush(ms);
    if (outboxIds.length) await processEmailOutbox({ ids: outboxIds, limit: outboxIds.length });
    return Promise.all(
      mocks.send.mock.calls.map(async ([workspaceId, options]) => ({
        workspaceId: workspaceId as string,
        to: options.to as string,
        subject: options.subject as string,
        text: await renderEmailText(options.react),
      })),
    );
  }

  it("batches an hour of applications into one email, once", async () => {
    const reader = await addMember(fx.workspaceId);
    await applicationFor(reader, "Ana");
    await applicationFor(reader, "Bruno", fx, new Date(Date.now() + 20 * 60_000));
    expect((await flush(59 * 60_000)).outboxIds).toEqual([]);

    const [mail, ...rest] = await deliver();
    expect(rest).toEqual([]);
    expect(mail!.to).toBe(`${reader}@example.test`);
    expect(mail!.subject).toMatch(/^2 new applications for Fixture job/);
    expect(mail!.text).toContain("Ana Sample");
    expect(mail!.text).toContain("Bruno Sample");
    expect(mail!.text).toContain("/account#notifications");
    expect((await outbox()).map((row) => [row.kind, row.status, row.payload])).toEqual([
      ["team.digest", "sent", { userId: reader }],
    ]);
    expect((await deliver(3 * HOUR)).length).toBe(1);
  });

  it("claims each row once with two schedulers, and keeps them when the claim crashes", async () => {
    const readers = [await addMember(fx.workspaceId), await addMember(fx.workspaceId)];
    for (const reader of readers) await applicationFor(reader);
    const now = new Date(Date.now() + 2 * HOUR);

    const crashing = new Proxy(db, {
      get(target, key) {
        if (key !== "transaction") return Reflect.get(target, key, target);
        return (run: Parameters<typeof db.transaction>[0]) =>
          db.transaction(async (tx) => {
            await run(tx);
            throw new Error("crash before commit");
          });
      },
    });
    expect((await flushTeamEmails({ now, database: crashing })).outboxIds).toEqual([]);
    expect(await outbox()).toEqual([]);
    expect((await queue()).every((row) => row.outboxId === null)).toBe(true);

    const runs = await Promise.all([flushTeamEmails({ now }), flushTeamEmails({ now })]);
    expect(runs.flatMap((run) => run.outboxIds)).toHaveLength(2);
    expect(await outbox()).toHaveLength(2);
    // A crash after claiming: the durable rows are delivered by whoever comes next.
    await Promise.all([
      processEmailOutbox({ workspaceId: fx.workspaceId }),
      processEmailOutbox({ workspaceId: fx.workspaceId }),
    ]);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("sends at once, as before, when no scheduler is running", async () => {
    const reader = await addMember(fx.workspaceId);
    await prefer(reader, { quietStart: 0, quietEnd: 1439 });
    const { applicationId } = await add();
    const later = new Date(Date.now() + 40 * DAY);
    expect(await canHoldTeamEmail(later)).toBe(false);
    const id = await enqueueTeamEmail({
      workspaceId: fx.workspaceId,
      userId: reader,
      mode: "digest",
      kind: "application.received.recruiter",
      payload: { ownerEmail: `${reader}@example.test` },
      about: { type: "application.created", applicationId },
      dedupeKey: `unscheduled:${applicationId}`,
      now: later,
    });
    expect(id).not.toBeNull();
    expect(await queue()).toEqual([]);
    expect((await outbox())[0]!.sendAt).toBeNull();
    await beat(later, "email-outbox");
    expect(await canHoldTeamEmail(later)).toBe(true);
    expect(await teamEmailDeliveryStatus(later)).toEqual({ scheduled: false, everScheduled: true });
  });

  it("says nothing about what the reader may no longer see, and sends nothing when that is all", async () => {
    const lose: Record<string, (userId: string) => Promise<unknown>> = {
      removed: (id) => db.delete(member).where(eq(member.userId, id)),
      suspended: (id) => db.update(member).set({ status: "suspended" }).where(eq(member.userId, id)),
      "without access": (id) => db.update(member).set({ role: "nothing" }).where(eq(member.userId, id)),
      "turned it off": (id) => prefer(id, { categories: { new_applications: { email: "off" } } }),
      muted: (id) =>
        db.insert(subscriptions).values({ workspaceId: fx.workspaceId, userId: id, jobId: fx.jobId, state: "muted" }),
    };
    for (const [name, change] of Object.entries(lose)) {
      const reader = await addMember(fx.workspaceId);
      await applicationFor(reader, name);
      await change(reader);
    }
    const suppressed = await addMember(fx.workspaceId);
    await applicationFor(suppressed);
    await db.insert(emailSuppressions).values({
      workspaceId: fx.workspaceId,
      email: `${suppressed}@example.test`,
      reason: "bounce",
    });

    expect(await deliver()).toEqual([]);
    expect((await outbox()).map((row) => row.status).sort()).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
      "cancelled",
      "cancelled",
      "failed",
    ]);
  });

  it("writes to today's address", async () => {
    const reader = await addMember(fx.workspaceId);
    await applicationFor(reader);
    await db.update(user).set({ email: `new-${reader}@example.test` }).where(eq(user.id, reader));
    expect((await deliver())[0]!.to).toBe(`new-${reader}@example.test`);
  });

  it("leaves out people anonymised or deleted meanwhile, and the reader themselves", async () => {
    const reader = await addMember(fx.workspaceId);
    const anonymised = await applicationFor(reader, "Anonymised");
    const deleted = await applicationFor(reader, "Deleted");
    const own = await applicationFor(reader, "Myself");
    await applicationFor(reader, "Kept");
    await db
      .update(candidates)
      .set({ anonymizedAt: new Date() })
      .where(eq(candidates.id, anonymised.candidateId));
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, deleted.candidateId));
    await db
      .update(candidates)
      .set({ email: `${reader}+jobs@example.test` })
      .where(eq(candidates.id, own.candidateId));

    const [mail] = await deliver();
    expect(mail!.subject).toMatch(/^New application for/);
    expect(mail!.text).toContain("Kept Sample");
    for (const hidden of ["Anonymised", "Deleted", "Myself"]) {
      expect(mail!.text + mail!.subject).not.toContain(hidden);
    }
  });

  it("names nobody when the workspace reviews without names", async () => {
    const reader = await addMember(fx.workspaceId);
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiResumeAnonymization: true });
    await applicationFor(reader, "Ana");
    const [mail] = await deliver();
    expect(mail!.text + mail!.subject).not.toContain("Ana");
    expect(mail!.text).toContain("A candidate");
  });

  it("keeps each workspace's digest to itself", async () => {
    const reader = await addMember(fx.workspaceId);
    await addMember(other.workspaceId, "recruiter", reader);
    await applicationFor(reader, "Here");
    await applicationFor(reader, "There", other);

    const mails = await deliver();
    expect(mails).toHaveLength(2);
    const by = Object.fromEntries(mails.map((mail) => [mail.workspaceId, mail.text]));
    expect(by[fx.workspaceId]).toContain("Here Sample");
    expect(by[fx.workspaceId]).not.toContain("There Sample");
    expect(by[other.workspaceId]).toContain("There Sample");
    expect(by[other.workspaceId]).not.toContain("Here Sample");
  });

  async function mention(reader: string, firstName = "Ana", now = new Date()) {
    const { candidateId } = await add();
    await named(candidateId, firstName);
    const [note] = await db
      .insert(candidateNotes)
      .values({ workspaceId: fx.workspaceId, candidateId, authorId: fx.userId, body: "SECRET-NOTE" })
      .returning({ id: candidateNotes.id });
    await notify({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      surface: "dashboard",
      event: { kind: "team", type: "mention", candidateId, recipients: [reader] },
      notificationType: "note.mentioned",
      title: "mentioned",
      body: "SECRET-NOTE",
      metadata: { noteId: note!.id },
      dedupeKey: `mention:${note!.id}`,
      now,
    });
    return `mention:${note!.id}`;
  }

  it("emails a mention only to whoever asked, after five minutes unread, without the note", async () => {
    const silent = await addMember(fx.workspaceId);
    await mention(silent);
    expect(await queue()).toEqual([]);

    const reader = await addMember(fx.workspaceId);
    await prefer(reader, { categories: { mentions: { email: "now" } } });
    const key = await mention(reader, "Read");
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, reader), eq(notifications.dedupeKey, key)));
    await mention(reader, "Unread");
    expect((await flush(4 * 60_000)).outboxIds).toEqual([]);

    const [mail, ...rest] = await deliver(6 * 60_000);
    expect(rest).toEqual([]);
    expect(mail!.subject).toBe(`Fixture ${fx.workspaceId.split("-")[1]} mentioned you on Unread Sample`);
    expect(mail!.text).not.toContain("SECRET-NOTE");
    expect(mail!.text).not.toContain("Read Sample");
  });

  it("holds mail through quiet hours, except about an interview within a day", async () => {
    const reader = await addMember(fx.workspaceId);
    await prefer(reader, { quietStart: 22 * 60, quietEnd: 7 * 60, timezone: "Europe/Madrid" });
    const now = new Date("2027-01-12T22:30:00Z");
    await beat(now);
    const send = (key: string, interviewAt: Date) =>
      enqueueTeamEmail({
        workspaceId: fx.workspaceId,
        userId: reader,
        mode: "now",
        kind: "interview.interviewer",
        payload: {},
        about: { type: "interview.scheduled", interviewAt },
        dedupeKey: key,
        now,
      });
    await send("later", new Date(now.getTime() + 3 * DAY));
    await send("soon", new Date(now.getTime() + 2 * HOUR));
    const rows = Object.fromEntries((await outbox()).map((row) => [row.dedupeKey, row.sendAt]));
    expect(rows).toEqual({ later: new Date("2027-01-13T06:00:00Z"), soon: null });
  });

  it("cancels held mail that names someone anonymised meanwhile", async () => {
    const reader = await addMember(fx.workspaceId);
    await prefer(reader, { quietStart: 0, quietEnd: 1439, timezone: "UTC" });
    const { applicationId, candidateId } = await add();
    const now = new Date("2027-01-12T12:00:00Z");
    await beat(now);
    const id = await enqueueTeamEmail({
      workspaceId: fx.workspaceId,
      userId: reader,
      mode: "now",
      kind: "application.received.recruiter",
      payload: { ownerEmail: `${reader}@example.test`, candidateName: "Ana Sample", applicationId },
      about: { type: "application.created", applicationId },
      dedupeKey: `held:${applicationId}`,
      now,
    });
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, candidateId));
    await db.update(emailOutbox).set({ sendAt: null }).where(eq(emailOutbox.id, id!));
    await processEmailOutbox({ ids: [id!] });
    expect(mocks.send).not.toHaveBeenCalled();
    expect((await outbox())[0]!.status).toBe("cancelled");
  });

  it("is delivered by the team-digests job, which needs the cron secret", async () => {
    const reader = await addMember(fx.workspaceId);
    await applicationFor(reader);
    await db
      .update(teamEmailQueue)
      .set({ dueAt: new Date(Date.now() - 60_000) })
      .where(eq(teamEmailQueue.userId, reader));
    const call = (secret: string) =>
      teamDigests(
        new NextRequest("https://ats.example.test/api/cron/team-digests", {
          method: "POST",
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
    expect((await call("wrong")).status).toBe(401);
    expect(mocks.send).not.toHaveBeenCalled();
    const response = await call(process.env.CRON_SECRET!);
    expect(await response.json()).toMatchObject({ ok: true, items: 1 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("sends a digest on the member's day and moves it out of quiet hours set since", async () => {
    const reader = await addMember(fx.workspaceId);
    await prefer(reader, {
      categories: { mentions: { email: "digest" } },
      timezone: "Europe/Madrid",
      digestDays: [1],
    });
    // A Wednesday: the weekly digest is due the following Monday at 08:00.
    const wednesday = new Date("2027-01-13T12:00:00Z");
    await mention(reader, "Ana", wednesday);
    const monday = new Date("2027-01-18T07:00:00Z");
    expect((await queue())[0]).toMatchObject({ mode: "digest", dueAt: monday });
    expect((await flushTeamEmails({ now: new Date(monday.getTime() - 1) })).outboxIds).toEqual([]);

    await db
      .update(notificationPreferences)
      .set({ quietStart: 0, quietEnd: 9 * 60 })
      .where(eq(notificationPreferences.userId, reader));
    expect((await flushTeamEmails({ now: monday })).outboxIds).toEqual([]);
    expect((await queue())[0]!.dueAt).toEqual(new Date("2027-01-18T08:00:00Z"));
    expect((await flushTeamEmails({ now: new Date("2027-01-18T08:00:00Z") })).outboxIds).toHaveLength(1);
  });

  it("catches up with one email after days down, and drops what is a week overdue", async () => {
    const reader = await addMember(fx.workspaceId);
    for (const name of ["Old", "Recent", "Newer"]) await applicationFor(reader, name);
    const [old, recent] = await queue();
    await db
      .update(teamEmailQueue)
      .set({ dueAt: new Date(Date.now() - 8 * DAY) })
      .where(eq(teamEmailQueue.id, old!.id));
    await db
      .update(teamEmailQueue)
      .set({ dueAt: new Date(Date.now() - 3 * DAY) })
      .where(eq(teamEmailQueue.id, recent!.id));

    expect((await flush(0)).dropped).toBe(1);
    await processEmailOutbox({ workspaceId: fx.workspaceId });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const text = await renderEmailText(mocks.send.mock.calls[0]![1].react);
    expect(text).toContain("Recent Sample");
    expect(text).toContain("Newer Sample");
    expect(text).not.toContain("Old Sample");
  });

  it("flushes a queue of 50,000 rows, one email each, and lists fifty", async () => {
    const readers: string[] = [];
    for (let i = 0; i < 25; i += 1) readers.push(await addMember(fx.workspaceId));
    const { candidateId } = await add();
    await db.execute(sql`
      insert into team_email_queue (workspace_id, user_id, category, type, candidate_id, mode, due_at, dedupe_key)
      select ${fx.workspaceId}, (${sql.param(readers)}::text[])[1 + n % 25], 'stage_outcome',
        'application.stage_changed', ${candidateId}::uuid, 'batch', now() - interval '1 minute', 'bulk:' || n
      from generate_series(1, 50000) n`);
    await db.execute(sql`
      insert into team_email_queue (workspace_id, user_id, category, type, job_id, mode, due_at, dedupe_key)
      select ${fx.workspaceId}, ${readers[0]}, 'stage_outcome', 'job.closed', ${fx.jobId}::uuid, 'digest', now() - interval '1 minute', 'job:' || n
      from generate_series(1, 60) n`);
    const started = Date.now();
    const { outboxIds, items } = await flush(0);
    const flushed = Date.now() - started;
    expect([outboxIds.length, items]).toEqual([25, 50060]);
    await processEmailOutbox({ ids: outboxIds, limit: 25 });
    expect(mocks.send).toHaveBeenCalledTimes(25);
    console.info(`50,060 rows: flush ${flushed} ms, delivery ${Date.now() - started - flushed} ms`);
    const first = mocks.send.mock.calls.find(([, options]) => options.to === `${readers[0]}@example.test`)!;
    expect(await renderEmailText(first[1].react)).toContain("And 11 more.");
  }, 120_000);
});
