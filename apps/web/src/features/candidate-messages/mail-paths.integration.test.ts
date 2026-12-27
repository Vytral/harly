import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  candidates,
  db,
  domainEventOutbox,
  mailMessages,
  mailThreads,
  mailboxes,
  organization,
} from "@harly/db";

/** Both paths that store mail a candidate sends, and what each does with it. */
const state = vi.hoisted(() => ({
  messages: [] as Array<{ uid: number; source: Buffer; flags: Set<string> }>,
  mailboxId: "",
  notify: vi.fn(async () => undefined),
}));
const registry = vi.hoisted(() => ({
  inboundMessageHandlers: [] as import("./inbound").InboundMessageHandler[],
}));
vi.mock("./handlers", () => registry);

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { uidValidity: 7 };
    async connect() {}
    async getMailboxLock() {
      return { release() {} };
    }
    async *fetch() {
      yield* state.messages;
    }
    async logout() {}
  },
}));
vi.mock("@/lib/mailbox/host-policy", () => ({
  pinMailHost: vi.fn(async (host: string) => ({ host, servername: host })),
}));
vi.mock("@/lib/mailbox/config", () => ({
  getMailboxConfig: vi.fn(async () => ({
    id: state.mailboxId,
    address: "jobs@example.test",
    uidValidity: null,
    lastUid: 0,
    imap: { host: "mail.example.test", port: 993, tls: true, user: "jobs", password: "x", folder: "INBOX" },
  })),
}));
vi.mock("@/server/notify/inbox", () => ({ notifyInboundEmail: state.notify }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { processInboundEmail } from "@/lib/email/inbound-processor";
import { syncMailbox } from "@/lib/mailbox/sync";

const workspaceId = `candidate-mail-${randomUUID().slice(0, 8)}`;
const sender = "ada@example.test";

describe.skipIf(process.env.RUN_MAILBOX_INTEGRATION !== "1")("candidate mail (database)", () => {
  let candidateId: string;

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "Mail", slug: workspaceId, createdAt: new Date() });
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: "Ada", lastName: "Lovelace", email: sender })
      .returning({ id: candidates.id });
    candidateId = candidate!.id;
    const [mailbox] = await db
      .insert(mailboxes)
      .values({
        workspaceId,
        address: "jobs@example.test",
        imapHost: "imap.example.test",
        imapPort: 993,
        imapUser: "jobs",
        imapPasswordCiphertext: "x",
        imapPasswordIv: "x",
        imapPasswordTag: "x",
        smtpHost: "smtp.example.test",
        smtpPort: 465,
        smtpUser: "jobs",
        smtpPasswordCiphertext: "x",
        smtpPasswordIv: "x",
        smtpPasswordTag: "x",
      })
      .returning({ id: mailboxes.id });
    state.mailboxId = mailbox!.id;
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });
  beforeEach(async () => {
    state.notify.mockClear();
    registry.inboundMessageHandlers.length = 0;
    await db.delete(mailThreads).where(eq(mailThreads.workspaceId, workspaceId));
  });

  const stored = () => db.select().from(mailMessages).where(eq(mailMessages.workspaceId, workspaceId));
  const events = () =>
    db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, workspaceId));

  it("stores a synced message once, notifies once and emits no event", async () => {
    state.messages = [
      {
        uid: 1,
        flags: new Set<string>(),
        source: Buffer.from(
          `From: Ada <${sender}>\r\nTo: jobs@example.test\r\nMessage-ID: <sync-1@example.test>\r\nSubject: Hello\r\nDate: ${new Date().toUTCString()}\r\n\r\nHi\r\n`,
        ),
      },
    ];

    expect(await syncMailbox(workspaceId)).toEqual({ imported: 1, skipped: 0 });
    expect(await syncMailbox(workspaceId)).toEqual({ imported: 0, skipped: 1 });

    expect(await stored()).toEqual([
      expect.objectContaining({ candidateId, direction: "inbound", messageId: "<sync-1@example.test>" }),
    ]);
    const [thread] = await db.select().from(mailThreads).where(eq(mailThreads.workspaceId, workspaceId));
    expect(thread).toMatchObject({ candidateId, unreadCount: 1 });
    expect(state.notify).toHaveBeenCalledTimes(1);
    expect(await events()).toEqual([]);
  });

  it("stores a provider delivery once, notifies once and emits no event", async () => {
    const delivery = {
      from: `Ada <${sender}>`,
      to: ["jobs@example.test"],
      subject: "Hello",
      textBody: "Hi",
      htmlBody: null,
      messageId: "<hook-1@example.test>",
      inReplyTo: null,
      references: [],
      receivedAt: new Date(),
      attachments: [],
      senderAuthenticated: true,
    } as never;

    await processInboundEmail(delivery, workspaceId);
    await processInboundEmail(delivery, workspaceId);

    expect(await stored()).toEqual([
      expect.objectContaining({ candidateId, direction: "inbound", messageId: "<hook-1@example.test>" }),
    ]);
    const [thread] = await db.select().from(mailThreads).where(eq(mailThreads.workspaceId, workspaceId));
    expect(thread).toMatchObject({ candidateId, unreadCount: 1 });
    expect(state.notify).toHaveBeenCalledTimes(1);
    expect(await events()).toEqual([]);
  });

  describe("handlers", () => {
    let calls: Array<[string, unknown]>;
    const handler = (name: string, fail: { tx?: boolean; after?: boolean } = {}) => ({
      name,
      inTransaction: async (_tx: unknown, message: unknown) => {
        calls.push([`${name}:tx`, message]);
        if (fail.tx) throw new Error(`${name} failed`);
      },
      afterCommit: async (message: unknown) => {
        calls.push([`${name}:after`, message]);
        if (fail.after) throw new Error(`${name} failed`);
      },
    });
    const synced = (uid: number, from = sender) => ({
      uid,
      flags: new Set<string>(),
      source: Buffer.from(
        `From: ${from}\r\nTo: jobs@example.test\r\nMessage-ID: <h-${uid}@example.test>\r\nSubject: Hello ${uid}\r\nDate: ${new Date().toUTCString()}\r\n\r\nHi\r\n`,
      ),
    });
    const delivered = (id: string, from = sender) =>
      ({
        from,
        to: ["jobs@example.test"],
        subject: "Hello",
        textBody: "Hi",
        htmlBody: null,
        messageId: id,
        inReplyTo: null,
        references: [],
        receivedAt: new Date(),
        attachments: [],
        senderAuthenticated: true,
      }) as never;
    const paths = [
      {
        channel: "mailbox",
        receive: async (from?: string) => {
          state.messages = [synced(10, from)];
          await syncMailbox(workspaceId);
        },
      },
      {
        channel: "provider",
        receive: (from?: string) => processInboundEmail(delivered("<h-hook@example.test>", from), workspaceId),
      },
    ];

    beforeEach(() => {
      calls = [];
    });

    it.each(paths)("run once per new candidate message ($channel)", async ({ channel, receive }) => {
      registry.inboundMessageHandlers.push(handler("a", { after: true }), handler("b"));
      await receive();
      await receive();

      const [message] = await stored();
      expect(calls.map(([name]) => name)).toEqual(["a:tx", "b:tx", "a:after", "b:after"]);
      for (const [, payload] of calls) {
        expect(payload).toMatchObject({
          workspaceId,
          candidateId,
          applicationId: null,
          threadId: message!.threadId,
          messageId: message!.id,
          channel,
          receivedAt: expect.any(Date),
          alreadyRead: false,
        });
      }
    });

    it("says which mail a machine sent, from the headers of a synced message", async () => {
      registry.inboundMessageHandlers.push(handler("a"));
      const auto = synced(11);
      auto.source = Buffer.from(auto.source.toString().replace("Subject:", "Auto-Submitted: auto-replied\r\nSubject:"));
      state.messages = [synced(10), auto];
      await syncMailbox(workspaceId);

      expect(calls.filter(([name]) => name === "a:tx").map(([, message]) => (message as { automatic?: boolean }).automatic)).toEqual([false, true]);
    });

    it.each(paths)("leave the message unstored for a retry when one fails ($channel)", async ({ receive }) => {
      registry.inboundMessageHandlers.push(handler("a", { tx: true }));
      await expect(receive()).rejects.toThrow("a failed");
      expect(await stored()).toEqual([]);
      expect(state.notify).not.toHaveBeenCalled();

      registry.inboundMessageHandlers.length = 0;
      registry.inboundMessageHandlers.push(handler("b"));
      calls = [];
      await receive();
      expect(await stored()).toHaveLength(1);
      expect(calls.map(([name]) => name)).toEqual(["b:tx", "b:after"]);
      expect(await db.select().from(mailThreads).where(eq(mailThreads.workspaceId, workspaceId))).toHaveLength(1);
    });

    it.each(paths)("stay silent for a sender who is no candidate ($channel)", async ({ receive }) => {
      registry.inboundMessageHandlers.push(handler("a"));
      await receive("stranger@example.test");
      expect(await stored()).toHaveLength(1);
      expect(calls).toEqual([]);
    });

    it("stay silent for the mailbox's own mail", async () => {
      registry.inboundMessageHandlers.push(handler("a"));
      state.messages = [
        {
          ...synced(11),
          source: Buffer.from(
            `From: jobs@example.test\r\nTo: ${sender}\r\nMessage-ID: <own@example.test>\r\nSubject: Ours\r\nDate: ${new Date().toUTCString()}\r\n\r\nHi\r\n`,
          ),
        },
      ];
      await syncMailbox(workspaceId);
      expect(await stored()).toEqual([expect.objectContaining({ candidateId, direction: "outbound" })]);
      expect(calls).toEqual([]);
    });
  });
});
