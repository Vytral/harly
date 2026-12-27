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
  notify: vi.fn(async (_input: unknown) => undefined),
}));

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
});
