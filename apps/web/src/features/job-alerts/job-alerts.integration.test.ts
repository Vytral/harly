import { randomUUID } from "node:crypto";

import { and, eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Job alerts on a real database: the double opt-in, what the form tells a
// stranger, the weekly email and every way of stopping it. The mail provider,
// the request and the staff context are the only fakes.

const state = vi.hoisted(() => ({
  ip: "198.51.100.1",
  sender: true,
  mail: [] as Array<{ to: string; subject: string; text: string; headers: Record<string, string> }>,
  pending: [] as Array<Promise<unknown>>,
  context: { organization: { id: "", slug: "" }, user: { id: "", email: "alerts-it@example.test" }, roleKey: "owner" },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (run: unknown) => run }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers({ "x-forwarded-for": state.ip }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => {
    state.pending.push(Promise.resolve().then(work));
  },
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/i18n/server", async () => {
  const { translatorFor } = await import("@/i18n/translator");
  return { getLocale: async () => "es", getTranslations: async (namespace: string) => translatorFor("en", namespace as never) };
});
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => structuredClone(state.context)),
  getWorkspaceContextOrNull: vi.fn(async () => structuredClone(state.context)),
}));
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (options: { to: string; subject: string; react: never; headers?: Record<string, string> }) => {
    const { renderEmailText } = await import("@harly/emails");
    const text = await renderEmailText(options.react);
    state.mail.push({ to: options.to, subject: options.subject, text, headers: options.headers ?? {} });
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    getWorkspaceEmailSender: async () => (state.sender ? { from: "jobs@example.test", send } : null),
    sendWorkspaceEmail: async (_workspaceId: string, options: Parameters<typeof send>[0]) => send(options),
  };
});

import {
  auditLogs,
  candidateLinks,
  candidates,
  db,
  emailOutbox,
  emailSuppressions,
  jobAlertSubscriptions,
  jobs,
} from "@harly/db";

import { redeemCandidateLink } from "@/features/candidate-links/redeem";
import { readCandidateLink } from "@/features/candidate-links/service";
import { linkPurposeHandler } from "@/features/candidate-links/purposes";
import { GET as unsubscribeGet, POST as unsubscribePost } from "@/app/api/public/job-alerts/unsubscribe/route";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";

import { saveJobAlertsEnabledAction, subscribeToJobAlertsAction } from "./actions";
import { queueJobAlertDigests } from "./digest";
import { getJobAlertForm } from "./form-data";
import {
  countSubscribers,
  jobAlertsAvailable,
  purgeUnconfirmedSubscriptions,
  unsubscribe,
  updateFilters,
} from "./service";
import { alertUnsubscribeHeaders } from "./token";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("job alerts", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  const address = () => `alerts-${randomUUID().slice(0, 8)}@example.test`;

  const subscribe = async (email: string, input: { departments?: string[]; locations?: string[] } = {}) => {
    state.ip = `198.51.100.${Math.floor(Math.random() * 250)}.${randomUUID().slice(0, 4)}`;
    const result = await subscribeToJobAlertsAction({
      workspaceSlug: fx.workspaceId,
      email,
      departments: input.departments ?? [],
      locations: input.locations ?? [],
      captchaToken: null,
    });
    await Promise.all(state.pending.splice(0));
    return result;
  };
  const rowOf = async (email: string) =>
    (await db.select().from(jobAlertSubscriptions).where(eq(jobAlertSubscriptions.email, email)))[0];
  const mailTo = (email: string) => state.mail.filter((mail) => mail.to === email);
  const linkIn = (text: string) => /\/c\/([A-Za-z0-9_-]{43})/.exec(text)![1]!;
  const confirmed = async (email = address(), input: Parameters<typeof subscribe>[1] = {}) => {
    await subscribe(email, input);
    await redeemCandidateLink(linkIn(mailTo(email).at(-1)!.text));
    state.mail.length = 0;
    return (await rowOf(email))!;
  };
  const addJob = async (title: string, values: Partial<typeof jobs.$inferInsert> = {}) => {
    const { jobId } = await fx.addJob();
    await db
      .update(jobs)
      .set({ title, department: "Engineering", location: "Madrid", publishedAt: new Date(), ...values })
      .where(eq(jobs.id, jobId));
    return jobId;
  };
  /** Moves everything that happened `days` into the past, then runs the job. */
  const runAfter = async (days: number, limit?: number) => {
    await travel(days);
    return queueJobAlertDigests(new Date(), limit);
  };
  const travel = async (days: number) => {
    const back = sql.raw(`interval '${days} days'`);
    await db
      .update(jobAlertSubscriptions)
      .set({
        confirmedAt: sql`${jobAlertSubscriptions.confirmedAt} - ${back}`,
        lastSentAt: sql`${jobAlertSubscriptions.lastSentAt} - ${back}`,
      })
      .where(eq(jobAlertSubscriptions.workspaceId, fx.workspaceId));
    await db
      .update(jobs)
      .set({ publishedAt: sql`${jobs.publishedAt} - ${back}` })
      .where(eq(jobs.workspaceId, fx.workspaceId));
  };
  const deliver = async () => {
    const rows = await db
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.status, "pending")));
    if (rows.length) await processEmailOutbox({ workspaceId: fx.workspaceId, ids: rows.map((row) => row.id) });
  };
  const digests = () =>
    db
      .select()
      .from(emailOutbox)
      .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "job.alert.digest")));

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    state.context.organization = { id: fx.workspaceId, slug: fx.workspaceId };
    users.push(await addMember(fx.workspaceId, "owner", "owner"));
    state.context.user.id = users[0]!;
    await db.update(jobs).set({ department: "Design", location: "Berlin", publishedAt: new Date(Date.now() - 30 * DAY) }).where(eq(jobs.id, fx.jobId));
  });

  beforeEach(async () => {
    state.sender = true;
    state.mail.length = 0;
    state.context.organization = { id: fx.workspaceId, slug: fx.workspaceId };
    state.context.user.id = users[0]!;
    state.context.roleKey = "owner";
    await db.delete(jobAlertSubscriptions).where(eq(jobAlertSubscriptions.workspaceId, fx.workspaceId));
    await db.delete(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
    await db.delete(emailSuppressions).where(eq(emailSuppressions.workspaceId, fx.workspaceId));
    await db.delete(jobs).where(and(eq(jobs.workspaceId, fx.workspaceId), like(jobs.title, "Alert %")));
    await saveJobAlertsEnabledAction(true);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });

  it("is off until switched on, hidden without a sender, and only settings:edit switches it", async () => {
    const form = () => getJobAlertForm({ id: other.workspaceId, slug: other.workspaceId, legalPages: null }, []);
    // A workspace with no setting, as every existing one.
    expect(await form()).toBeNull();
    expect(await jobAlertsAvailable(other.workspaceId)).toBe(false);
    state.context.organization = { id: fx.workspaceId, slug: fx.workspaceId };
    expect(await jobAlertsAvailable(fx.workspaceId)).toBe(true);
    state.sender = false;
    expect(await jobAlertsAvailable(fx.workspaceId)).toBe(false);
    expect(await subscribe(address())).toEqual({ ok: false, code: "unavailable" });

    const viewer = await addMember(fx.workspaceId, "viewer", "viewer");
    users.push(viewer);
    state.context.user.id = viewer;
    state.context.roleKey = "viewer";
    await expect(saveJobAlertsEnabledAction(false)).rejects.toThrow();
    state.sender = true;
    expect(await jobAlertsAvailable(fx.workspaceId)).toBe(true);
  });

  it("subscribes nobody until the address confirms, with one email and no candidate", async () => {
    const email = address();
    const candidatesBefore = (await db.select().from(candidates).where(eq(candidates.workspaceId, fx.workspaceId))).length;
    expect(await subscribe(email.toUpperCase(), { departments: ["Design", "Injected"] })).toEqual({ ok: true });
    const pending = (await rowOf(email))!;
    expect(pending).toMatchObject({ confirmedAt: null, locale: "es", filters: { departments: ["Design"], locations: [] } });
    expect(await countSubscribers(fx.workspaceId)).toBe(0);
    expect(mailTo(email)).toHaveLength(1);
    expect(mailTo(email)[0]!.headers).not.toHaveProperty("List-Unsubscribe");
    await addJob("Alert before confirming");
    expect((await runAfter(8)).queued).toBe(0);

    // Opening the link, as a mail scanner does, changes nothing.
    const raw = linkIn(mailTo(email)[0]!.text);
    const found = (await readCandidateLink(raw))!;
    expect(await linkPurposeHandler(found.link.purpose)!.describe(found.link, found.state)).toMatchObject({ submit: "Confirm" });
    expect((await rowOf(email))!.confirmedAt).toBeNull();

    expect((await redeemCandidateLink(raw))!.redirectTo).toMatch(/^\/job-alerts\/.+\?confirmed=1$/);
    expect(await redeemCandidateLink(raw)).toBeNull();
    expect(await countSubscribers(fx.workspaceId)).toBe(1);
    expect((await db.select().from(candidates).where(eq(candidates.workspaceId, fx.workspaceId))).length).toBe(candidatesBefore);
  });

  it("answers the same for a new, pending, subscribed or suppressed address", async () => {
    const subscriber = await confirmed(address(), { departments: ["Design"] });
    const pending = address();
    const blocked = address();
    await db.insert(emailSuppressions).values({ workspaceId: fx.workspaceId, email: blocked, reason: "unsubscribe" });
    const answers = [
      await subscribe(address()),
      await subscribe(pending),
      await subscribe(pending),
      await subscribe(subscriber.email),
      await subscribe(blocked),
    ];
    expect(answers).toEqual(Array(5).fill({ ok: true }));
    // Somebody else's request changes nothing for a subscriber, who gets the way to the preferences.
    expect((await rowOf(subscriber.email))!.filters).toEqual(subscriber.filters);
    expect(mailTo(subscriber.email)[0]!.text).toContain("/job-alerts/");
    expect(mailTo(blocked)).toEqual([]);
    expect(await rowOf(blocked)).toBeUndefined();
  });

  it("sends an address at most three emails a day and limits one origin", async () => {
    const email = address();
    for (let index = 0; index < 6; index += 1) expect(await subscribe(email)).toEqual({ ok: true });
    expect(mailTo(email)).toHaveLength(3);
    // Only the newest confirmation works.
    expect(await redeemCandidateLink(linkIn(mailTo(email)[0]!.text))).toBeNull();
    expect(await redeemCandidateLink(linkIn(mailTo(email)[2]!.text))).not.toBeNull();

    const fixed = { workspaceSlug: fx.workspaceId, departments: [], locations: [], captchaToken: null };
    state.ip = "203.0.113.77";
    const results = [];
    for (let index = 0; index < 11; index += 1) results.push(await subscribeToJobAlertsAction({ ...fixed, email: address() }));
    await Promise.all(state.pending.splice(0));
    expect(results.at(-1)).toEqual({ ok: false, code: "busy" });
    expect(results.slice(0, 10)).toEqual(Array(10).fill({ ok: true }));
  });

  it("emails only new open jobs that match, once each", async () => {
    const subscription = await confirmed();
    // Nothing new: the design job was published before the subscription.
    expect((await runAfter(8)).queued).toBe(0);
    await addJob("Alert engineer");
    await addJob("Alert closed", { status: "closed" });
    await addJob("Alert draft", { status: "draft", publishedAt: null });
    await addJob("Alert trashed", { deletedAt: new Date() });
    await addJob("Alert expired", { validThrough: new Date(Date.now() - DAY) });
    // Not a week since the last look.
    expect((await runAfter(1)).queued).toBe(0);
    expect((await runAfter(7)).queued).toBe(1);
    await deliver();
    const [mail] = mailTo(subscription.email);
    expect(mail!.text).toContain("Alert engineer");
    for (const title of ["closed", "draft", "trashed", "expired"]) expect(mail!.text).not.toContain(`Alert ${title}`);
    expect(mail!.text).toContain("/job-alerts/");
    expect(mail!.headers["List-Unsubscribe"]).toContain("/api/public/job-alerts/unsubscribe?token=");
    expect(mail!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect((await runAfter(8)).queued).toBe(0);
  });

  it("never announces a job again, and forgets the ones that closed", async () => {
    const subscription = await confirmed();
    const sentIds = async () => (await rowOf(subscription.email))!.sentJobIds;
    await travel(1);
    const jobId = await addJob("Alert reopened");
    expect((await runAfter(8)).queued).toBe(1);
    expect(await sentIds()).toEqual([jobId]);
    // Closed: forgotten. Reopened, with the date of its first publication: not new.
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, jobId));
    expect((await runAfter(8)).queued).toBe(0);
    expect(await sentIds()).toEqual([]);
    await db.update(jobs).set({ status: "open" }).where(eq(jobs.id, jobId));
    expect((await runAfter(8)).queued).toBe(0);
  });

  it("does not send an open job again when its publication date moves", async () => {
    await confirmed();
    await travel(1);
    const jobId = await addJob("Alert moved");
    expect((await runAfter(8)).queued).toBe(1);
    await db.update(jobs).set({ publishedAt: new Date() }).where(eq(jobs.id, jobId));
    expect((await runAfter(8)).queued).toBe(0);
  });

  it("applies the chosen departments and locations", async () => {
    await addJob("Alert seed", { department: "Sales", location: "Lisbon" });
    const subscription = await confirmed(address(), { departments: ["Sales"] });
    await addJob("Alert wrong team");
    await addJob("Alert right team", { department: "Sales", location: "Porto" });
    await runAfter(8);
    await deliver();
    expect(mailTo(subscription.email)[0]!.text).toContain("Alert right team");
    expect(mailTo(subscription.email)[0]!.text).not.toContain("Alert wrong team");
  });

  it("does not send a job closed between queueing and sending", async () => {
    const subscription = await confirmed();
    const jobId = await addJob("Alert closing");
    expect((await runAfter(8)).queued).toBe(1);
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, jobId));
    await deliver();
    expect(mailTo(subscription.email)).toEqual([]);
    expect((await digests())[0]).toMatchObject({ status: "cancelled" });
  });

  it("queues each email once with two schedulers, and resumes a bounded run", async () => {
    const addresses = [address(), address(), address()];
    for (const email of addresses) await confirmed(email);
    await travel(1);
    await addJob("Alert twice");
    await travel(8);
    const now = new Date();
    const runs = await Promise.all([queueJobAlertDigests(now), queueJobAlertDigests(now)]);
    expect(runs[0]!.queued + runs[1]!.queued).toBe(3);
    expect(await digests()).toHaveLength(3);
    // A run that stops at its limit leaves the rest for the next one.
    await travel(1);
    await addJob("Alert next week");
    await travel(8);
    const next = new Date();
    expect((await queueJobAlertDigests(next, 2)).queued).toBe(2);
    expect((await queueJobAlertDigests(next, 2)).queued).toBe(1);
    expect(await digests()).toHaveLength(6);
  });

  it("stops at once on suppression, unsubscribe or switching off", async () => {
    const suppressed = await confirmed();
    const leaving = await confirmed();
    await addJob("Alert stop");
    expect((await runAfter(8)).queued).toBe(2);
    await db.insert(emailSuppressions).values({ workspaceId: fx.workspaceId, email: suppressed.email, reason: "manual" });
    const url = alertUnsubscribeHeaders({ workspaceId: fx.workspaceId, subscriptionId: leaving.id })["List-Unsubscribe"]!.slice(1, -1);
    const call = (method: "GET" | "POST") => Object.assign(new Request(url, { method }), { nextUrl: new URL(url) }) as never;
    // Following the link, as a scanner does, leaves the subscription.
    const got = await unsubscribeGet(call("GET"));
    expect(got.status).toBe(303);
    expect(await rowOf(leaving.email)).toBeDefined();
    expect((await unsubscribePost(call("POST"))).status).toBe(200);
    expect((await unsubscribePost(call("POST"))).status).toBe(200);
    expect(await rowOf(leaving.email)).toBeUndefined();
    await deliver();
    expect(mailTo(suppressed.email)).toEqual([]);
    expect(mailTo(leaving.email)).toEqual([]);

    const trail = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, leaving.id));
    expect(trail.map((entry) => entry.action).sort()).toEqual(["job_alerts.confirmed", "job_alerts.unsubscribed"]);
    expect(JSON.stringify(trail)).not.toContain(leaving.email);

    const off = await confirmed();
    await travel(1);
    await addJob("Alert off");
    await saveJobAlertsEnabledAction(false);
    expect((await runAfter(8)).queued).toBe(0);
    expect(await rowOf(off.email)).toBeDefined();
  });

  it("only lets a link act on its own workspace's subscription", async () => {
    const subscription = await confirmed();
    expect(await unsubscribe(other.workspaceId, subscription.id)).toBe(false);
    expect(await updateFilters(other.workspaceId, subscription.id, { departments: [], locations: [] })).toBe(false);
    expect(await rowOf(subscription.email)).toBeDefined();
  });

  it("deletes unconfirmed rows and their links after 48 hours", async () => {
    const stale = address();
    const fresh = address();
    const kept = await confirmed();
    await subscribe(stale);
    await subscribe(fresh);
    await db
      .update(jobAlertSubscriptions)
      .set({ createdAt: new Date(Date.now() - 3 * DAY) })
      .where(sql`${jobAlertSubscriptions.email} in (${stale}, ${kept.email})`);
    const staleId = (await rowOf(stale))!.id;
    await purgeUnconfirmedSubscriptions();
    expect(await rowOf(stale)).toBeUndefined();
    expect(await rowOf(fresh)).toBeDefined();
    expect(await rowOf(kept.email)).toBeDefined();
    const links = await db.select().from(candidateLinks).where(sql`${candidateLinks.data}->>'subscriptionId' = ${staleId}`);
    expect(links).toEqual([]);
  });
});
