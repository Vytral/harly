/**
 * Candidate links against a real database: what is stored, who can be signed in
 * by an emailed link, how one is spent, and what each refusal answers.
 */
import { createHash, randomUUID } from "node:crypto";

import { eq, inArray, like } from "drizzle-orm";
import { createElement } from "react";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applications,
  auditLogs,
  candidateLinks,
  candidatePortalPasskeys,
  candidatePortalSessions,
  candidates,
  db,
  emailOutbox,
  mailMessages,
  rateLimitBuckets,
  workspaceSettings,
} from "@harly/db";
import { renderEmailText, type ApplicationReceivedCandidate } from "@harly/emails";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const state = vi.hoisted(() => ({
  cookie: "",
  mail: [] as Array<{ to: string; subject: string; react: unknown }>,
  pending: [] as Promise<unknown>[],
  hasSender: true,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (state.cookie ? { value: state.cookie } : undefined),
    set: (_name: string, value: string) => {
      state.cookie = value;
    },
    delete: () => undefined,
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => {
    state.pending.push(Promise.resolve().then(work));
  },
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (options: { to: string; subject: string; react: never }) => {
    state.mail.push(options);
    const { renderEmailText } = await import("@harly/emails");
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text: await renderEmailText(options.react) };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: (_workspaceId: string, options: never) => send(options),
    getWorkspaceEmailSender: async () => (state.hasSender ? { send } : null),
  };
});

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!runPipelineIntegration)("candidate links (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;
  let workspaceId: string;

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= "test-only-secret";
  });
  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });
  beforeEach(async () => {
    state.cookie = "";
    state.mail.length = 0;
    state.hasSender = true;
    // Only the per-origin budgets of these pages: other files share the table.
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:link%"));
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
    workspaceId = fixture.workspaceId;
    await db
      .insert(workspaceSettings)
      .values({ organizationId: workspaceId, candidatePortalEnabled: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { candidatePortalEnabled: true } });
  });

  async function applicant() {
    const { applicationId, candidateId } = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    const [{ email }] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, candidateId));
    return { applicationId, candidateId, email };
  }
  type Applicant = Awaited<ReturnType<typeof applicant>>;

  async function firstEntry(who: Applicant) {
    const { firstEntryUrl } = await import("./first-entry");
    const url = await firstEntryUrl({ workspaceId, ...who });
    return url ? url.split("/c/")[1]! : null;
  }

  const sessionsOf = (candidateId: string) =>
    db.select().from(candidatePortalSessions).where(eq(candidatePortalSessions.candidateId, candidateId));
  const linksOf = (candidateId: string) => db.select().from(candidateLinks).where(eq(candidateLinks.candidateId, candidateId));
  const settle = async () => {
    while (state.pending.length > 0) await state.pending.shift();
  };

  async function post(token: string, extra: { intent?: string; headers?: Record<string, string>; next?: string } = {}) {
    const { POST } = await import("@/app/api/portal/auth/link/route");
    const body = new FormData();
    body.set("token", token);
    if (extra.intent) body.set("intent", extra.intent);
    if (extra.next) body.set("next", extra.next);
    const response = await POST(
      new NextRequest("http://harly.test/api/portal/auth/link", {
        method: "POST",
        body,
        headers: extra.headers ?? { "sec-fetch-site": "same-origin" },
      }),
    );
    await settle();
    const location = new URL(response.headers.get("location")!);
    return { status: response.status, path: location.pathname + location.search, response };
  }

  it("stores only the hash of 256 random bits", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    expect(token).toMatch(/^[\w-]{43}$/);
    const [row] = await linksOf(who.candidateId);
    expect(row!.tokenHash).toBe(sha(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeGreaterThan(7 * 86_400_000 - 60_000);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeLessThan(7 * 86_400_000 + 60_000);
  });

  it("lets exactly one of many concurrent submissions through", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    const { redeemCandidateLink } = await import("./redeem");
    const outcomes = await Promise.all(Array.from({ length: 12 }, () => redeemCandidateLink(token)));
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    const responses = await Promise.all([post(token), post(token)]);
    expect(responses.map((r) => r.path)).toEqual([`/c/${token}`, `/c/${token}`]);
  });

  it("opening reads only; submitting signs in once and leads to the application", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    const Page = (await import("@/app/(public)/c/[token]/page")).default;
    await Page({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });
    expect((await linksOf(who.candidateId))[0]!.usedAt).toBeNull();
    expect(await sessionsOf(who.candidateId)).toHaveLength(0);

    // A destination in the request is ignored: there is no redirect to steer.
    const first = await post(token, { next: "https://evil.example/" });
    expect(first.status).toBe(303);
    expect(first.path).toBe(
      `/portal/profile?setup=password&next=${encodeURIComponent(`/portal/applications/${who.applicationId}`)}`,
    );
    expect(await sessionsOf(who.candidateId)).toHaveLength(1);
    const again = await post(token);
    expect(again.path).toBe(`/c/${token}`);
    expect(await sessionsOf(who.candidateId)).toHaveLength(1);
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, workspaceId));
    expect(audit.map((row) => row.action)).toContain("portal.login");
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it("answers unknown, revoked, expired, used and switched-off links alike", async () => {
    const who = await applicant();
    const tokens = { revoked: (await firstEntry(who))!, expired: (await firstEntry(who))!, off: (await firstEntry(who))! };
    await db.update(candidateLinks).set({ revokedAt: new Date() }).where(eq(candidateLinks.tokenHash, sha(tokens.revoked)));
    await db.update(candidateLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(candidateLinks.tokenHash, sha(tokens.expired)));
    await db.update(workspaceSettings).set({ candidatePortalEnabled: false }).where(eq(workspaceSettings.organizationId, workspaceId));
    for (const token of ["A".repeat(43), tokens.revoked, tokens.expired, tokens.off]) {
      const answer = await post(token);
      expect({ status: answer.status, path: answer.path.replace(token, "<t>") }).toEqual({ status: 303, path: "/c/<t>" });
      expect(answer.response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(answer.response.headers.get("cache-control")).toBe("no-store");
    }
    expect(await sessionsOf(who.candidateId)).toHaveLength(0);
  });

  it("refuses a forged submission and keeps the link", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    const forged: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }, { origin: "null" }];
    for (const headers of forged) {
      expect((await post(token, { headers })).path).toBe(`/c/${token}`);
    }
    expect((await linksOf(who.candidateId))[0]!.usedAt).toBeNull();
  });

  it("replaces the session of someone signed in as somebody else", async () => {
    const other = await applicant();
    const { createPortalSession } = await import("@/lib/portal-auth");
    state.cookie = await createPortalSession(other.candidateId, workspaceId);
    const theirs = state.cookie;
    const who = await applicant();
    await post((await firstEntry(who))!);
    expect(state.cookie).not.toBe(theirs);
    expect(await sessionsOf(other.candidateId)).toHaveLength(0);
    expect(await sessionsOf(who.candidateId)).toHaveLength(1);
  });

  it("is issued only to someone with no way in, where an emailed secret may sign in", async () => {
    const who = await applicant();
    const set = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
      db.update(workspaceSettings).set(values).where(eq(workspaceSettings.organizationId, workspaceId));
    const methods = (only: Record<string, boolean>) =>
      set({ portalAuthMethods: { password: false, accessCode: false, magicLink: false, google: false, ...only } as never });

    await methods({ accessCode: true });
    expect(await firstEntry(who)).toBeNull();
    process.env.GOOGLE_CLIENT_ID = "test";
    process.env.GOOGLE_CLIENT_SECRET = "test";
    await methods({ google: true });
    expect(await firstEntry(who)).toBeNull();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    await methods({ magicLink: true });
    expect(await firstEntry(who)).not.toBeNull();
    await set({ portalAuthMethods: null, candidatePortalEnabled: false });
    expect(await firstEntry(who)).toBeNull();
    await set({ candidatePortalEnabled: true });

    await db.insert(candidatePortalPasskeys).values({ candidateId: who.candidateId, workspaceId, credentialId: randomUUID(), credentialPublicKey: "key", deviceType: "singleDevice" });
    expect(await firstEntry(who)).toBeNull();
    await db.delete(candidatePortalPasskeys).where(eq(candidatePortalPasskeys.candidateId, who.candidateId));

    const { createPortalSession } = await import("@/lib/portal-auth");
    await createPortalSession(who.candidateId, workspaceId);
    expect(await firstEntry(who)).toBeNull();
  });

  it("dies with a new address, a sign-in, a password and a deleted candidate", async () => {
    const { redeemCandidateLink } = await import("./redeem");

    const moved = await applicant();
    const old = (await firstEntry(moved))!;
    await db.update(candidates).set({ email: `new-${moved.email}` }).where(eq(candidates.id, moved.candidateId));
    expect(await redeemCandidateLink(old)).toBeNull();

    const signedIn = await applicant();
    const beforeSession = (await firstEntry(signedIn))!;
    const { createPortalSession } = await import("@/lib/portal-auth");
    await createPortalSession(signedIn.candidateId, workspaceId);
    expect(await redeemCandidateLink(beforeSession)).toBeNull();

    const secured = await applicant();
    const beforePassword = (await firstEntry(secured))!;
    const { setCandidatePassword } = await import("@/lib/portal-credentials");
    await setCandidatePassword(secured.candidateId, workspaceId, "a long enough passphrase");
    expect(await redeemCandidateLink(beforePassword)).toBeNull();

    const gone = await applicant();
    const beforeDeletion = (await firstEntry(gone))!;
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, gone.candidateId));
    expect(await redeemCandidateLink(beforeDeletion)).toBeNull();
    // Refused links are not spent.
    expect((await linksOf(gone.candidateId))[0]!.usedAt).toBeNull();
  });

  it("sends a replacement only to the address, three times an hour", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    await post(token);
    state.mail.length = 0;
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push((await post(token, { intent: "renew" })).path);
    answers.push((await post("B".repeat(43), { intent: "renew" })).path.replace("B".repeat(43), token));
    expect(new Set(answers)).toEqual(new Set([`/c/${token}?sent=1`]));
    expect(state.mail.map((mail) => mail.to)).toEqual([who.email, who.email, who.email]);
    const rows = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, workspaceId));
    expect(JSON.stringify(rows)).not.toContain("/c/");
    const stored = await db.select().from(mailMessages).where(eq(mailMessages.workspaceId, workspaceId));
    expect(stored).toHaveLength(0);
  });

  it("keeps the token out of the outbox, the inbox and the rate limit keys", async () => {
    const who = await applicant();
    const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
    const id = await enqueueEmailOutbox(
      workspaceId,
      "application.received.candidate",
      { candidateEmail: who.email, applicationId: who.applicationId, jobTitle: "Engineer", portalEnabled: true },
      `confirmation-${who.applicationId}`,
    );
    await processEmailOutbox({ workspaceId, ids: [id] });
    const sent = await renderEmailText(state.mail[0]!.react as never);
    const token = /\/c\/([\w-]{43})/.exec(sent)![1]!;
    const rows = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, workspaceId));
    const stored = await db.select().from(mailMessages).where(eq(mailMessages.workspaceId, workspaceId));
    const buckets = await db.select().from(rateLimitBuckets);
    expect(stored.length).toBe(1);
    expect(stored[0]!.textBody).toContain("/c/…");
    expect(JSON.stringify([rows, stored, buckets])).not.toContain(token);

    // A reply that quotes the email comes back without it too.
    const { insertCanonicalMessage } = await import("@/lib/mail/canonical");
    await insertCanonicalMessage({
      workspaceId,
      source: "provider",
      mailboxId: null,
      subject: "Re: your application",
      participantEmail: who.email,
      candidateId: who.candidateId,
      direction: "inbound",
      fromEmail: who.email,
      toEmails: ["jobs@example.test"],
      textBody: `> See your application: https://ci.example.invalid/c/${token}`,
      htmlBody: `<a href="https://ci.example.invalid/c/${token}">x</a>`,
      messageId: `<${randomUUID()}@example.test>`,
      receivedAt: new Date(),
    });
    const replies = await db.select().from(mailMessages).where(eq(mailMessages.workspaceId, workspaceId));
    expect(JSON.stringify(replies)).not.toContain(token);
  });

  it("keeps the ordinary confirmation for someone who can already sign in, or with the portal off", async () => {
    const { createPortalSession } = await import("@/lib/portal-auth");
    const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
    for (const portalEnabled of [true, false]) {
      const who = await applicant();
      if (portalEnabled) await createPortalSession(who.candidateId, workspaceId);
      state.mail.length = 0;
      const id = await enqueueEmailOutbox(
        workspaceId,
        "application.received.candidate",
        { candidateEmail: who.email, applicationId: who.applicationId, portalEnabled },
        `plain-${who.applicationId}`,
      );
      await processEmailOutbox({ workspaceId, ids: [id] });
      const sent = state.mail[0]!.react as ReturnType<typeof createElement<Parameters<typeof ApplicationReceivedCandidate>[0]>>;
      expect(sent.props.portalUrl).toBe(
        portalEnabled ? `https://ci.example.invalid/portal/applications/${who.applicationId}` : undefined,
      );
      expect(sent.props.signsIn).toBe(false);
      expect(await linksOf(who.candidateId)).toHaveLength(0);
    }
  });

  it("tells the owner of the address once a day that they already applied", async () => {
    const who = await applicant();
    const [{ jobId }] = await db.select({ jobId: applications.jobId }).from(applications).where(eq(applications.id, who.applicationId));
    const { sendAlreadyAppliedNotice } = await import("./notices");
    const notice = () => sendAlreadyAppliedNotice({ workspaceId, jobId, email: who.email.toUpperCase() });
    await Promise.all([notice(), notice(), notice()]);
    expect(state.mail).toHaveLength(1);
    expect(state.mail[0]!.to).toBe(who.email);
    await sendAlreadyAppliedNotice({ workspaceId, jobId, email: "nobody@example.test" });
    expect(state.mail).toHaveLength(1);
  });

  it("can be revoked, and old rows are purged", async () => {
    const who = await applicant();
    const token = (await firstEntry(who))!;
    const { purgeCandidateLinks, readCandidateLink, revokeCandidateLinks } = await import("./service");
    expect(await revokeCandidateLinks(db, { workspaceId, candidateId: who.candidateId })).toBe(1);
    expect(await readCandidateLink(token)).toBeNull();

    await firstEntry(who);
    const age = (days: number, ids: string[]) =>
      db.update(candidateLinks).set({ expiresAt: new Date(Date.now() - days * 86_400_000) }).where(inArray(candidateLinks.id, ids));
    const [kept, purged] = await linksOf(who.candidateId);
    await age(29, [kept!.id]);
    await age(31, [purged!.id]);
    await purgeCandidateLinks();
    expect((await linksOf(who.candidateId)).map((row) => row.id)).toEqual([kept!.id]);
  });
});
