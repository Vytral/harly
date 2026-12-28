import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  domainEventOutbox,
  mailMessages,
  mailThreads,
  mailboxes,
  member,
  notifications,
  workspaceSettings,
} from "@harly/db";

const state = vi.hoisted(() => ({
  workspaceId: "",
  userId: "",
  sent: [] as Array<Record<string, unknown>>,
  sender: false,
  failSend: false,
  mailbox: false as boolean,
  inbox: [] as Array<{ uid: number; source: Buffer; flags: Set<string> }>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn(async () => undefined),
  getRolePolicy: vi.fn(async () => ({ permissions: ["candidates:view"], scope: { jobAccess: "all", departments: [], regions: [] } })),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: state.workspaceId, name: "Northwind" },
    user: { id: state.userId, email: "robin@example.test" },
    role: "admin",
  })),
}));
vi.mock("@/features/search/workspace-search", () => ({
  resolveSearchActor: vi.fn(async () => ({
    workspaceId: state.workspaceId,
    userId: state.userId,
    permissions: ["candidates:view"],
    scope: { jobAccess: "all", departments: [], regions: [] },
  })),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getWorkspaceEmailSender: async () =>
    state.sender
      ? {
          from: "Northwind <jobs@example.test>",
          send: async (options: Record<string, unknown>) => {
            if (state.failSend) throw new Error("provider down");
            state.sent.push(options);
            return { messageId: options.messageId as string, from: "Northwind <jobs@example.test>" };
          },
        }
      : null,
}));
vi.mock("@/lib/mailbox/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/config")>()),
  getMailboxConfig: vi.fn(async () =>
    state.mailbox
      ? {
          id: state.mailbox && mailboxId,
          address: "jobs@example.test",
          uidValidity: null,
          lastUid: 0,
          imap: { host: "mail.example.test", port: 993, tls: true, user: "jobs", password: "x", folder: "INBOX" },
          smtp: { host: "mail.example.test", port: 465, tls: true, user: "jobs", password: "x", sentFolder: null },
        }
      : null,
  ),
}));
vi.mock("@/lib/mailbox/host-policy", () => ({
  pinMailHost: vi.fn(async (host: string) => ({ host, servername: host })),
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (options: Record<string, unknown>) => {
        state.sent.push(options);
        return { messageId: options.messageId };
      },
    }),
  },
}));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { uidValidity: 7 };
    async connect() {}
    async getMailboxLock() {
      return { release() {} };
    }
    async *fetch() {
      yield* state.inbox;
    }
    async logout() {}
  },
}));

import {
  linkMailboxThreadToApplicationAction,
  linkMailboxThreadToCandidateAction,
  replyMailboxThreadAction,
} from "@/features/mailbox/actions";
import { anonymizeCandidateForRetention } from "@/features/candidates/retention";
import { listPortalMessages, sendPortalMessage } from "@/features/portal/messages";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import { processInboundEmail } from "@/lib/email/inbound-processor";
import { syncMailbox } from "@/lib/mailbox/sync";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

let mailboxId = "";
const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("portal messages (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;

  const settings = (workspaceId: string, values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: workspaceId, ...values })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: values });

  async function newApplication() {
    const made = await fx.addApplication({ stageId: fx.stages.screening!.id });
    // An outside applicant: the team's mail here is all at example.test.
    await db
      .update(candidates)
      .set({ email: `${made.candidateId}@applicant.test` })
      .where(eq(candidates.id, made.candidateId));
    const [row] = await db.select().from(candidates).where(eq(candidates.id, made.candidateId));
    return {
      ...made,
      email: row!.email,
      principal: { workspaceId: fx.workspaceId, candidateId: made.candidateId },
    };
  }
  type Applicant = Awaited<ReturnType<typeof newApplication>>;
  const ask = (who: Applicant, body = "When will I hear from you?", clientId: string = randomUUID()) =>
    sendPortalMessage(who.principal, {
      applicationId: who.applicationId,
      body,
      clientId,
      subject: "Question about Engineer",
    });
  const threads = (applicationId: string) =>
    db.select().from(mailThreads).where(eq(mailThreads.applicationId, applicationId));
  const messages = (candidateId: string) =>
    db.select().from(mailMessages).where(eq(mailMessages.candidateId, candidateId));
  const notices = (candidateId: string) =>
    db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, candidateId));
  const reply = (threadId: string, body: string, idempotencyKey: string = randomUUID()) =>
    replyMailboxThreadAction({ threadId, body, idempotencyKey });
  const conversation = async (who: Applicant) =>
    (await listPortalMessages(who.principal, who.applicationId))!.messages.map((message) => [message.mine, message.body]);

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    state.workspaceId = fx.workspaceId;
    state.userId = fx.userId;
    await db.insert(member).values({ id: randomUUID(), organizationId: fx.workspaceId, userId: fx.userId, role: "admin", createdAt: new Date() });
    for (const workspace of [fx, other]) {
      await settings(workspace.workspaceId, { candidatePortalEnabled: true, candidateMessagesEnabled: true });
    }
    const [mailbox] = await db
      .insert(mailboxes)
      .values({
        workspaceId: fx.workspaceId,
        address: "jobs@example.test",
        imapHost: "mail.example.test",
        imapPort: 993,
        imapUser: "jobs",
        imapPasswordCiphertext: "x",
        imapPasswordIv: "x",
        imapPasswordTag: "x",
        smtpHost: "mail.example.test",
        smtpPort: 465,
        smtpUser: "jobs",
        smtpPasswordCiphertext: "x",
        smtpPasswordIv: "x",
        smtpPasswordTag: "x",
      })
      .returning({ id: mailboxes.id });
    mailboxId = mailbox!.id;
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });
  beforeEach(() => {
    Object.assign(state, { sent: [], sender: false, failSend: false, mailbox: false, inbox: [] });
  });

  it("is absent until the workspace turns it on, and with the portal off", async () => {
    const who = await newApplication();
    for (const values of [
      { candidateMessagesEnabled: null },
      { candidateMessagesEnabled: false },
      { candidateMessagesEnabled: true, candidatePortalEnabled: false },
    ]) {
      await settings(fx.workspaceId, values);
      expect(await listPortalMessages(who.principal, who.applicationId)).toBeNull();
      expect(await ask(who)).toEqual({ ok: false, reason: "unavailable" });
    }
    await settings(fx.workspaceId, { candidateMessagesEnabled: true, candidatePortalEnabled: true });
    expect(await threads(who.applicationId)).toEqual([]);
  });

  it("lets a candidate reach only their own applications in their workspace", async () => {
    const who = await newApplication();
    const stranger = await newApplication();
    await ask(who);
    for (const principal of [stranger.principal, { ...who.principal, workspaceId: other.workspaceId }]) {
      expect(await listPortalMessages(principal, who.applicationId)).toBeNull();
      expect(
        await sendPortalMessage(principal, { applicationId: who.applicationId, body: "x", clientId: randomUUID(), subject: "s" }),
      ).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(await messages(who.candidateId)).toHaveLength(1);
  });

  it("stores a double click and a retry once, in one conversation", async () => {
    const who = await newApplication();
    const clientId = randomUUID();
    const first = await Promise.all([ask(who, "Hello", clientId), ask(who, "Hello", clientId)]);
    expect(first).toEqual([{ ok: true }, { ok: true }]);
    expect(await ask(who, "Hello", clientId)).toEqual({ ok: true });
    await Promise.all([ask(who, "Second"), ask(who, "Third")]);

    const [thread, extra] = await threads(who.applicationId);
    expect(extra).toBeUndefined();
    expect(thread).toMatchObject({ candidateId: who.candidateId, unreadCount: 3, source: "provider", mailboxId: null });
    expect(thread!.portalAt).toBeInstanceOf(Date);
    expect((await messages(who.candidateId)).map((row) => row.textBody).sort()).toEqual(["Hello", "Second", "Third"]);
    const events = await db
      .select()
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.aggregateId, who.candidateId), eq(domainEventOutbox.eventName, "candidate.message_received")));
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events.map((event) => event.payload))).not.toContain("Hello");
  });

  it("tells the application's owner, and nobody without access", async () => {
    const who = await newApplication();
    await ask(who, "Anyone?");
    const [thread] = await threads(who.applicationId);
    const told = await db.select().from(notifications).where(eq(notifications.href, `/dashboard/inbox?thread=${thread!.id}`));
    expect(told.map((row) => [row.userId, row.type, row.body])).toEqual([[fx.userId, "candidate.message", null]]);
  });

  it("closes 30 days after an application ended", async () => {
    const who = await newApplication();
    // As a withdrawal leaves it; the row itself was touched just now, which does not count.
    const end = async (days: number) => {
      await db.update(applications).set({ status: "withdrawn", updatedAt: new Date() }).where(eq(applications.id, who.applicationId));
      await db
        .delete(activityEvents)
        .where(and(eq(activityEvents.entityId, who.applicationId), eq(activityEvents.type, "application.withdrawn")));
      await db.insert(activityEvents).values({
        workspaceId: fx.workspaceId,
        actorId: null,
        entityType: "application",
        entityId: who.applicationId,
        type: "application.withdrawn",
        createdAt: new Date(Date.now() - days * DAY),
      });
    };
    await end(29);
    expect((await listPortalMessages(who.principal, who.applicationId))!.open).toBe(true);
    const clientId = randomUUID();
    expect(await ask(who, "Still there?", clientId)).toEqual({ ok: true });
    await end(31);
    expect((await listPortalMessages(who.principal, who.applicationId))!.open).toBe(false);
    expect(await ask(who)).toEqual({ ok: false, reason: "closed" });
    // The retry of what was stored in time is still a success.
    expect(await ask(who, "Still there?", clientId)).toEqual({ ok: true });
  });

  it("limits how much a candidate can write", async () => {
    const who = await newApplication();
    for (let index = 0; index < 10; index += 1) expect(await ask(who, `Question ${index}`)).toEqual({ ok: true });
    expect(await ask(who)).toEqual({ ok: false, reason: "rate_limited" });
    expect(await ask(who, "x".repeat(2001))).toEqual({ ok: false, reason: "invalid" });
    expect(await ask(who, "   ")).toEqual({ ok: false, reason: "invalid" });
    expect(await messages(who.candidateId)).toHaveLength(10);
  });

  it("shows only what the candidate wrote or was sent", async () => {
    const who = await newApplication();
    await ask(who, "Mine");
    const [thread] = await threads(who.applicationId);
    const mail = (direction: "inbound" | "outbound", fromEmail: string, toEmails: string[], textBody: string) => ({
      workspaceId: fx.workspaceId,
      threadId: thread!.id,
      candidateId: who.candidateId,
      applicationId: who.applicationId,
      direction,
      fromEmail,
      toEmails,
      subject: "Re",
      textBody,
      messageId: `<${randomUUID()}@example.test>`,
      receivedAt: new Date(Date.now() + 1000),
    });
    await db.insert(mailMessages).values([
      mail("inbound", "colleague@example.test", ["jobs@example.test"], "Internal remark"),
      mail("outbound", "jobs@example.test", ["colleague@example.test"], "Forwarded with a note"),
      mail("inbound", `Ada <${who.email.toUpperCase()}>`, [], "By email\nOn Monday Robin <robin@example.test> wrote:\n> Hi"),
    ]);
    // Mail outside the portal conversation never appears.
    const [plain] = await db
      .insert(mailThreads)
      .values({ workspaceId: fx.workspaceId, source: "provider", subject: "Other", normalizedSubject: "other", candidateId: who.candidateId, applicationId: who.applicationId })
      .returning({ id: mailThreads.id });
    await db.insert(mailMessages).values({ ...mail("outbound", "jobs@example.test", [who.email], "Another thread"), threadId: plain!.id });

    expect(await conversation(who)).toEqual([
      [true, "Mine"],
      [true, "By email"],
    ]);
  });

  it("shows an internal applicant only what was written in Harly", async () => {
    const who = await newApplication();
    const email = `${who.candidateId}@example.test`;
    await db.update(candidates).set({ email }).where(eq(candidates.id, who.candidateId));
    await ask(who, "Mine");
    const [thread] = await threads(who.applicationId);
    await db.insert(mailMessages).values({
      workspaceId: fx.workspaceId,
      threadId: thread!.id,
      candidateId: who.candidateId,
      applicationId: who.applicationId,
      direction: "outbound",
      fromEmail: "jobs@example.test",
      toEmails: [email],
      subject: "Re",
      textBody: "Between colleagues",
      messageId: `<${randomUUID()}@example.test>`,
      receivedAt: new Date(Date.now() + 1000),
    });

    expect(await conversation(who)).toEqual([[true, "Mine"]]);
  });

  it("keeps a portal conversation with its candidate and application", async () => {
    const who = await newApplication();
    const stranger = await newApplication();
    await ask(who);
    const [thread] = await threads(who.applicationId);
    expect((await linkMailboxThreadToCandidateAction({ threadId: thread!.id, candidateId: stranger.candidateId })).ok).toBe(false);
    expect((await linkMailboxThreadToApplicationAction({ threadId: thread!.id, applicationId: null })).ok).toBe(false);
    expect((await threads(who.applicationId))[0]).toMatchObject({ candidateId: who.candidateId });
  });

  it("answers in the portal only when nothing can send, once per compose", async () => {
    const who = await newApplication();
    await ask(who, "Question");
    const [thread] = await threads(who.applicationId);
    const key = randomUUID();

    const [one, two] = await Promise.all([reply(thread!.id, "Answer", key), reply(thread!.id, "Answer", key)]);
    expect(one).toMatchObject({ ok: true, emailed: false });
    expect(two).toMatchObject({ ok: true });
    expect(await reply(thread!.id, "Answer", key)).toMatchObject({ ok: true });
    // Two people answering at once are two answers.
    await Promise.all([reply(thread!.id, "From Robin"), reply(thread!.id, "From Sam")]);

    expect(state.sent).toEqual([]);
    expect((await conversation(who)).map(([, body]) => body).sort()).toEqual(["Answer", "From Robin", "From Sam", "Question"]);
    expect((await notices(who.candidateId)).map((row) => [row.type, row.href])).toEqual(
      Array(3).fill(["message_received", `/portal/applications/${who.applicationId}#messages`]),
    );
    expect((await reply(thread!.id, "  ")).ok).toBe(false);
    expect(
      (await replyMailboxThreadAction({ threadId: thread!.id, body: "File", idempotencyKey: randomUUID(), attachments: [{ filename: "a.txt", contentType: "text/plain", base64: "aGk=" }] })).ok,
    ).toBe(false);
  });

  it("emails the same message once, and takes the emailed answer into the same conversation", async () => {
    const who = await newApplication();
    await ask(who, "Question");
    const [thread] = await threads(who.applicationId);
    state.sender = true;
    state.failSend = true;
    const key = randomUUID();
    expect((await reply(thread!.id, "Answer", key)).ok).toBe(false);
    expect(await conversation(who)).toEqual([[true, "Question"], [false, "Answer"]]);

    state.failSend = false;
    expect(await reply(thread!.id, "Answer", key)).toMatchObject({ ok: true, emailed: true });
    expect(await reply(thread!.id, "Answer", key)).toMatchObject({ ok: true, emailed: true });
    expect(state.sent).toHaveLength(1);
    const stored = await messages(who.candidateId);
    expect(stored).toHaveLength(2);
    const answer = stored.find((row) => row.direction === "outbound")!;
    expect(state.sent[0]).toMatchObject({ to: who.email, messageId: answer.messageId, text: "Answer" });

    await processInboundEmail(
      {
        from: `Ada <${who.email}>`,
        to: ["jobs@example.test"],
        subject: "Re: Question about Engineer",
        textBody: `Thank you\n> Answer`,
        htmlBody: null,
        messageId: `<reply-${randomUUID()}@example.test>`,
        inReplyTo: answer.messageId,
        references: [answer.messageId!],
        receivedAt: new Date(),
        attachments: [],
        senderAuthenticated: true,
      } as never,
      fx.workspaceId,
    );
    expect((await threads(who.applicationId)).length).toBe(1);
    expect(await conversation(who)).toEqual([[true, "Question"], [false, "Answer"], [true, "Thank you"]]);
  });

  it("posts once when a failed email is sent again from a new compose", async () => {
    const who = await newApplication();
    await ask(who, "Question");
    const [thread] = await threads(who.applicationId);
    state.sender = true;
    state.failSend = true;
    await reply(thread!.id, "Answer");
    state.failSend = false;
    expect(await reply(thread!.id, "Answer")).toMatchObject({ ok: true, emailed: true });
    expect(await messages(who.candidateId)).toHaveLength(2);
    expect(state.sent).toHaveLength(1);
  });

  it("answers from the synced mailbox without duplicating the Sent copy", async () => {
    const who = await newApplication();
    await ask(who, "Question");
    const [thread] = await threads(who.applicationId);
    state.mailbox = true;
    expect(await reply(thread!.id, "Answer")).toMatchObject({ ok: true, emailed: true });
    const sent = state.sent[0] as { messageId: string };
    const raw = (from: string, to: string, id: string, extra: string) => ({
      uid: Math.floor(Math.random() * 1_000_000) + 1,
      flags: new Set<string>(),
      source: Buffer.from(
        `From: ${from}\r\nTo: ${to}\r\nMessage-ID: ${id}\r\n${extra}Subject: Re: Question about Engineer\r\nDate: ${new Date(Date.now() + 2000).toUTCString()}\r\n\r\nSee you\r\n`,
      ),
    });
    state.inbox = [
      raw("jobs@example.test", who.email, sent.messageId, ""),
      raw(who.email, "jobs@example.test", `<m-${randomUUID()}@example.test>`, `In-Reply-To: ${sent.messageId}\r\n`),
    ];
    expect(await syncMailbox(fx.workspaceId)).toEqual({ imported: 1, skipped: 1 });
    expect(await conversation(who)).toEqual([[true, "Question"], [false, "Answer"], [true, "See you"]]);
    expect(await threads(who.applicationId)).toHaveLength(1);
  });

  it("is part of the candidate's export and goes with anonymization", async () => {
    const who = await newApplication();
    await ask(who, "Portal question to export");
    const [thread] = await threads(who.applicationId);
    await reply(thread!.id, "Portal answer to export");

    const data = JSON.stringify(await buildCandidateDataExport({ candidateId: who.candidateId, workspaceId: fx.workspaceId }));
    expect(data).toContain("Portal question to export");
    expect(data).toContain("Portal answer to export");

    const old = new Date(Date.now() - 400 * DAY);
    await db.update(applications).set({ status: "withdrawn", updatedAt: old }).where(eq(applications.id, who.applicationId));
    await db.update(candidates).set({ updatedAt: old, lastActivityAt: old }).where(eq(candidates.id, who.candidateId));
    expect(await anonymizeCandidateForRetention(who.candidateId, fx.workspaceId, 12)).toBe("anonymized");
    expect(await messages(who.candidateId)).toEqual([]);
    expect(await threads(who.applicationId)).toEqual([]);
    expect(await notices(who.candidateId)).toEqual([]);
    expect(await ask(who)).toEqual({ ok: false, reason: "unavailable" });
  });
});
