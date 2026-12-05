import { beforeEach, describe, expect, it, vi } from "vitest";

// Mailbox reply/create actions must turn reservation conflicts into typed results
// (`code: "delivery_unknown"`) rather than throwing into the composer.

const mocks = vi.hoisted(() => ({
  queue: [] as unknown[][],
  sendCanonicalEmail: vi.fn(),
  reserveLegacy: vi.fn(),
  resolveUnknown: vi.fn(),
  mailboxConfig: vi.fn(async (): Promise<unknown> => null),
  blocked: vi.fn(async (): Promise<unknown> => null),
  sendMail: vi.fn(async () => ({ messageId: "<m1@example.com>" })),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/mailbox/compose-shared", async () => {
  const { z } = await import("zod");
  return {
    composerAttachmentsSchema: () => z.array(z.any()).optional(),
    decodeComposerAttachments: () => [],
    richBodyReact: () => null,
  };
});
vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  desc: (value: unknown) => value,
  eq: (...values: unknown[]) => values,
  isNull: (value: unknown) => value,
}));

function chain() {
  const link: Record<string, unknown> = {};
  link.from = () => link;
  link.where = () => link;
  link.innerJoin = () => link;
  link.orderBy = () => link;
  link.limit = async () => mocks.queue.shift() ?? [];
  link.set = () => link;
  link.returning = async () => [];
  return link;
}

vi.mock("@harly/db", () => ({
  db: {
    select: () => chain(),
    update: () => chain(),
    insert: () => ({ values: () => ({ returning: async () => [{ id: "mm-1" }] }) }),
  },
  applications: { id: "id", candidateId: "candidateId", workspaceId: "workspaceId", jobId: "jobId", appliedAt: "appliedAt" },
  candidates: { id: "id", workspaceId: "workspaceId", deletedAt: "deletedAt", email: "email" },
  jobs: { id: "id", workspaceId: "workspaceId", deletedAt: "deletedAt" },
  mailMessages: { threadId: "threadId", workspaceId: "workspaceId", receivedAt: "receivedAt" },
  mailThreads: { id: "id", workspaceId: "workspaceId", lastMessageAt: "lastMessageAt" },
  member: {},
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({
    organization: { id: "ws-1" },
    user: { id: "user-1", email: "recruiter@example.com" },
  }),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({ requirePermission: async () => ({}) }));
vi.mock("@/features/search/workspace-search", () => ({ resolveSearchActor: async () => ({}) }));
vi.mock("@/features/mailbox/data", () => ({ mailThreadScopeSql: () => undefined }));
vi.mock("@/lib/mailbox/config", () => ({ getMailboxConfig: () => mocks.mailboxConfig() }));
vi.mock("@/lib/email/suppression", () => ({ findBlockingSuppression: () => mocks.blocked() }));
vi.mock("@/features/email-templates/template-html.server", () => ({
  sanitizeComposerHtml: (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, ""),
}));
vi.mock("@/lib/mailbox/host-policy", () => ({ pinMailHost: async (host: string) => ({ host, servername: host }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: mocks.sendMail }) } }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/mailbox/sync", () => ({ syncMailbox: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: vi.fn() }));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: vi.fn() }));
vi.mock("@/lib/ai/surfaces/mailbox-assistance", () => ({
  generateMailboxReplyWithAI: vi.fn(),
  generateMailboxSummaryWithAI: vi.fn(),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: async () => ({ send: vi.fn() }) }));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: async () => undefined }));
vi.mock("@/lib/mail/canonical", () => ({ insertCanonicalMessage: vi.fn() }));
vi.mock("@/lib/mail/send-canonical-email", () => ({
  sendCanonicalEmail: (...args: unknown[]) => mocks.sendCanonicalEmail(...args),
}));
vi.mock("@/lib/mail/legacy-delivery", () => ({
  completeLegacyMailDelivery: vi.fn(),
  failLegacyMailDelivery: vi.fn(),
  reserveLegacyMailDelivery: (...args: unknown[]) => mocks.reserveLegacy(...args),
  resolveUnknownMailDelivery: (...args: unknown[]) => mocks.resolveUnknown(...args),
}));

import { MailDeliveryConflictError } from "@/lib/mail/delivery-state";
import {
  createMailboxThreadAction,
  replyMailboxThreadAction,
  resolveUnknownMailDeliveryAction,
} from "@/features/mailbox/actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const THREAD_ID = "00000000-0000-4000-8000-000000000001";
const THREAD = {
  id: THREAD_ID,
  workspaceId: "ws-1",
  candidateId: null,
  applicationId: null,
  participantEmail: "candidate@example.com",
  subject: "Hello",
};

beforeEach(() => {
  mocks.queue.length = 0;
  mocks.sendCanonicalEmail.mockReset();
  mocks.reserveLegacy.mockReset();
  mocks.resolveUnknown.mockReset();
  mocks.mailboxConfig.mockReset();
  mocks.mailboxConfig.mockResolvedValue(null);
  mocks.blocked.mockReset();
  mocks.blocked.mockResolvedValue(null);
  mocks.sendMail.mockClear();
});

describe("replies on connected-mailbox threads", () => {
  const imapConfig = {
    address: "hiring@example.com",
    imap: { host: "imap.example.com", port: 993, tls: true, user: "u", password: "p" },
    smtp: { host: "smtp.example.com", port: 465, tls: true, user: "u", password: "p", sentFolder: null },
  };

  beforeEach(() => {
    mocks.mailboxConfig.mockResolvedValue(imapConfig);
    mocks.reserveLegacy.mockResolvedValue({ kind: "reserved", id: "d-1", messageId: "<d1@example.com>" });
  });

  it("does not send to a suppressed address", async () => {
    mocks.queue.push([{ ...THREAD, source: "imap" }], []);
    mocks.blocked.mockResolvedValue({ email: "candidate@example.com", reason: "hard_bounce", detail: null });

    const result = await replyMailboxThreadAction({
      threadId: THREAD_ID, body: "Hi", idempotencyKey: "k-1", attachments: [],
    });

    expect(result).toMatchObject({ ok: false });
    expect(mocks.reserveLegacy).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("sanitizes composer HTML before it leaves", async () => {
    mocks.queue.push([{ ...THREAD, source: "imap" }], []);

    await replyMailboxThreadAction({
      threadId: THREAD_ID, body: "Hi", html: "<p>Hello</p><script>steal()</script>", idempotencyKey: "k-2", attachments: [],
    });

    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    const sent = (mocks.sendMail.mock.calls[0] as unknown as [{ html?: string }])[0];
    expect(sent.html).toBe("<p>Hello</p>");
    expect(JSON.stringify(mocks.reserveLegacy.mock.calls[0])).not.toContain("steal()");
  });
});

describe("mailbox actions and delivery conflicts", () => {
  it("returns a typed delivery_unknown result for a reply instead of throwing", async () => {
    mocks.queue.push([THREAD], []); // thread lookup, then last message
    mocks.sendCanonicalEmail.mockRejectedValue(new MailDeliveryConflictError("delivery_unknown"));

    const result = await replyMailboxThreadAction({
      threadId: THREAD_ID,
      body: "Following up",
      idempotencyKey: "compose-1",
      attachments: [],
    });

    expect(result).toMatchObject({ ok: false, code: "delivery_unknown" });
    expect((result as { error: string }).error).toContain("couldn't confirm this was sent");
  });

  it("maps an in-progress conflict on create to a typed result", async () => {
      mocks.queue.push([]); // candidate lookup is skipped without a candidate id
    mocks.sendCanonicalEmail.mockRejectedValue(new MailDeliveryConflictError("delivery_in_progress"));

    const result = await createMailboxThreadAction({
      toEmail: "new@example.com",
      subject: "Hi",
      body: "Hello",
      idempotencyKey: "compose-2",
      attachments: [],
    });

    expect(result).toMatchObject({ ok: false, code: "delivery_in_progress" });
  });

  it("turns other canonical failures into a plain retryable error, never a thrown one", async () => {
    mocks.queue.push([THREAD], []);
    mocks.sendCanonicalEmail.mockRejectedValue(new Error("provider down"));

    const result = await replyMailboxThreadAction({
      threadId: THREAD_ID,
      body: "Hello",
      idempotencyKey: "compose-3",
      attachments: [],
    });

    expect(result).toEqual({ ok: false, error: "Unable to send. Please try again." });
  });

  it("confirms an unknown delivery as sent only when the server finds one", async () => {
    mocks.resolveUnknown.mockResolvedValueOnce(true);
    await expect(resolveUnknownMailDeliveryAction({ idempotencyKey: "compose-1" })).resolves.toEqual({ ok: true });
    expect(mocks.resolveUnknown).toHaveBeenCalledWith({ workspaceId: "ws-1", idempotencyKey: "compose-1" });

    mocks.resolveUnknown.mockResolvedValueOnce(false);
    await expect(resolveUnknownMailDeliveryAction({ idempotencyKey: "compose-9" })).resolves.toMatchObject({ ok: false });
  });
});
