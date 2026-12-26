import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

import { db, mailMessages, mailboxes, organization } from "@harly/db";

const state = vi.hoisted(() => ({
  messages: [] as Array<{ uid: number; source: Buffer; flags: Set<string> }>,
  config: null as null | Record<string, unknown>,
}));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { uidValidity: 7 };
    async connect() {}
    async getMailboxLock() {
      return { release() {} };
    }
    async *fetch(range: string) {
      const since = Number(range.split(":")[0]);
      yield* state.messages.filter((message) => message.uid >= since);
    }
    async logout() {}
  },
}));
vi.mock("@/lib/mailbox/host-policy", () => ({ pinMailHost: vi.fn(async (host: string) => ({ host, servername: host })) }));
vi.mock("@/lib/mailbox/config", () => ({
  getMailboxConfig: vi.fn(async () => {
    const [row] = await db.select().from(mailboxes).where(eq(mailboxes.id, state.config!.id as string));
    return { ...state.config, uidValidity: row!.uidValidity, lastUid: row!.lastUid };
  }),
}));
vi.mock("@/server/notify/inbox", () => ({ notifyInboundEmail: vi.fn(async () => undefined) }));

import { syncMailbox } from "./sync";

const workspaceId = `mailbox-sync-${randomUUID().slice(0, 8)}`;

function email(uid: number, subject: string, body = "Hello") {
  return {
    uid,
    flags: new Set<string>(),
    source: Buffer.from(
      `From: Ada <ada@example.test>\r\nTo: jobs@example.test\r\nMessage-ID: <${uid}@example.test>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\n\r\n${body}\r\n`,
    ),
  };
}

describe.skipIf(process.env.RUN_MAILBOX_INTEGRATION !== "1")("mailbox sync (database)", () => {
  let mailboxId: string;

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "Sync", slug: workspaceId, createdAt: new Date() });
    const secret = { Ciphertext: "x", Iv: "x", Tag: "x" };
    const [row] = await db
      .insert(mailboxes)
      .values({
        workspaceId,
        address: "jobs@example.test",
        imapHost: "imap.example.test",
        imapPort: 993,
        imapUser: "jobs",
        imapPasswordCiphertext: secret.Ciphertext,
        imapPasswordIv: secret.Iv,
        imapPasswordTag: secret.Tag,
        smtpHost: "smtp.example.test",
        smtpPort: 465,
        smtpUser: "jobs",
        smtpPasswordCiphertext: secret.Ciphertext,
        smtpPasswordIv: secret.Iv,
        smtpPasswordTag: secret.Tag,
      })
      .returning({ id: mailboxes.id });
    mailboxId = row!.id;
    const server = { host: "mail.example.test", port: 993, tls: true, user: "jobs", password: "x" };
    state.config = { id: mailboxId, workspaceId, address: "jobs@example.test", enabled: true, imap: { ...server, folder: "INBOX" }, smtp: { ...server, sentFolder: "Sent" } };
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });
  beforeEach(async () => {
    await db.delete(mailMessages).where(eq(mailMessages.workspaceId, workspaceId));
    await db.update(mailboxes).set({ lastUid: 0, uidValidity: null, lastError: null }).where(eq(mailboxes.id, mailboxId));
  });

  const stored = () =>
    db.select().from(mailMessages).where(eq(mailMessages.workspaceId, workspaceId)).orderBy(asc(mailMessages.imapUid));
  const mailbox = async () => (await db.select().from(mailboxes).where(eq(mailboxes.id, mailboxId)))[0]!;

  it("imports a message with NUL characters and everything after it", async () => {
    state.messages = [email(1, "First"), email(2, "Bro\0ken", "te\0xt"), email(3, "Third")];

    expect(await syncMailbox(workspaceId)).toEqual({ imported: 3, skipped: 0 });
    const rows = await stored();
    expect(rows.map((row) => row.subject)).toEqual(["First", "Broken", "Third"]);
    expect(rows[1]!.textBody).toContain("text");
    expect((await mailbox()).lastUid).toBe(3);
  });

  it("stops at an outage without passing the message it could not save", async () => {
    state.messages = [email(1, "First"), email(2, "Second")];
    const insert = db.insert.bind(db);
    let messageInserts = 0;
    const spy = vi.spyOn(db, "insert").mockImplementation(((table: unknown) => {
      if (table === mailMessages && (messageInserts += 1) === 2) throw new Error("connection lost");
      return insert(table as never);
    }) as never);

    await expect(syncMailbox(workspaceId)).rejects.toThrow("connection lost");
    spy.mockRestore();
    expect((await mailbox()).lastUid).toBe(1);

    await syncMailbox(workspaceId);
    expect((await stored()).map((row) => row.subject)).toEqual(["First", "Second"]);
  });
});
