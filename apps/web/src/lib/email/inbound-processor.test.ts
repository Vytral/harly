import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const values = vi.fn();
  const notifyInboundEmail = vi.fn();

  return {
    selectResults,
    values,
    notifyInboundEmail,
    selectChain: () => {
      const chain: Record<string, (...args: unknown[]) => unknown> = {};
      chain.from = () => chain;
      chain.innerJoin = () => chain;
      chain.where = () => chain;
      chain.orderBy = () => chain;
      chain.limit = async () => selectResults.shift() ?? [];
      return chain;
    },
  };
});

vi.mock("@harly/db", () => ({
  applications: {
    id: "applications.id",
    candidateId: "applications.candidateId",
    jobId: "applications.jobId",
    inboundToken: "applications.inboundToken",
    workspaceId: "applications.workspaceId",
  },
  candidates: {
    id: "candidates.id",
    firstName: "candidates.firstName",
    lastName: "candidates.lastName",
  },
  jobs: {
    id: "jobs.id",
    workspaceId: "jobs.workspaceId",
    deletedAt: "jobs.deletedAt",
  },
  candidateMessages: {
    id: "candidateMessages.id",
    workspaceId: "candidateMessages.workspaceId",
    providerMessageId: "candidateMessages.providerMessageId",
  },
  mailThreads: {
    id: "mailThreads.id",
    workspaceId: "mailThreads.workspaceId",
    mailboxId: "mailThreads.mailboxId",
    source: "mailThreads.source",
    conversationId: "mailThreads.conversationId",
    candidateId: "mailThreads.candidateId",
    applicationId: "mailThreads.applicationId",
    normalizedSubject: "mailThreads.normalizedSubject",
    participantEmail: "mailThreads.participantEmail",
    status: "mailThreads.status",
    lastMessageAt: "mailThreads.lastMessageAt",
    unreadCount: "mailThreads.unreadCount",
  },
  mailMessages: {
    id: "mailMessages.id",
    workspaceId: "mailMessages.workspaceId",
    threadId: "mailMessages.threadId",
    messageId: "mailMessages.messageId",
    createdAt: "mailMessages.createdAt",
  },
  mailAttachments: {
    workspaceId: "mailAttachments.workspaceId",
    messageId: "mailAttachments.messageId",
    storageKey: "mailAttachments.storageKey",
  },
  db: {
    select: vi.fn(mocks.selectChain),
    insert: vi.fn(() => ({
      values: (...args: unknown[]) => {
        mocks.values(...args);
        return {
          onConflictDoNothing: () => ({
            returning: async () => [{ id: "message-1", threadId: "thread-existing" }],
          }),
          returning: async () => [{ id: "message-1", threadId: "thread-existing" }],
        };
      },
    })),
    update: vi.fn(() => ({
      set: () => ({ where: async () => [] }),
    })),
    // A candidate's message is inserted in a transaction.
    async transaction(run: (tx: unknown) => unknown) {
      return run(this);
    },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => args,
  eq: (...args: unknown[]) => args,
  isNull: (...args: unknown[]) => args,
  desc: (...args: unknown[]) => args,
  sql: (...args: unknown[]) => args,
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  getServerLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }),
}));

vi.mock("@/lib/storage", () => ({
  storage: { put: vi.fn() },
}));
vi.mock("@/server/notify/inbox", () => ({
  notifyInboundEmail: mocks.notifyInboundEmail,
}));
// The processor alone; what the handlers do with a message has its own tests.
vi.mock("@/features/candidate-messages/handlers", () => ({ inboundMessageHandlers: [] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { db } from "@harly/db";
import { storage } from "@/lib/storage";
import { processInboundEmail } from "./inbound-processor";

const email = {
  messageId: "provider-message-1",
  from: "candidate@example.com",
  to: ["reply+token@updates.example.com"],
  subject: "Availability",
  textBody: "I can meet next week.",
  attachments: [],
  receivedAt: new Date(),
};

describe("processInboundEmail", () => {
  beforeEach(() => {
    mocks.selectResults.length = 0;
    mocks.values.mockClear();
    mocks.notifyInboundEmail.mockClear();
    vi.mocked(db.insert).mockClear();
    vi.mocked(storage.put).mockReset();
    vi.mocked(storage.put).mockResolvedValue(undefined);
  });

  it("records a routed reply and alerts the hiring team", async () => {
    mocks.selectResults.push(
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      [],
    );

    await processInboundEmail(email, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        source: "legacy-webhook",
        candidateId: "candidate-1",
        applicationId: "application-1",
        mailboxId: null,
      }),
    );
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        candidateId: "candidate-1",
        applicationId: "application-1",
        direction: "inbound",
        messageId: "provider-message-1",
      }),
    );
    expect(mocks.notifyInboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        jobId: "job-1",
        candidateId: "candidate-1",
        subject: "Availability",
      }),
    );
  });

  it("reads an HTML-only reply as text instead of storing an empty message", async () => {
    mocks.selectResults.push(
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      [],
    );

    await processInboundEmail(
      { ...email, textBody: "", htmlBody: "<p>Tuesday works.</p><p>Thanks!</p>" },
      "workspace-1",
    );

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "inbound", textBody: "Tuesday works.\nThanks!" }),
    );
  });

  it("keeps a message without a reply token as an unlinked thread instead of dropping it", async () => {
    // The sender lookup finds nobody.
    mocks.selectResults.push([]);

    await processInboundEmail(
      { ...email, from: "Stranger <stranger@example.org>", to: ["hiring@updates.example.com"] },
      "workspace-1",
    );

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        candidateId: null,
        applicationId: null,
        participantEmail: "stranger@example.org",
      }),
    );
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: null,
        applicationId: null,
        direction: "inbound",
        fromEmail: "Stranger <stranger@example.org>",
      }),
    );
    expect(mocks.notifyInboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        jobId: null,
        candidateId: null,
        candidateName: "Stranger <stranger@example.org>",
      }),
    );
  });

  it("does not link by sender when the provider reported no passing authentication", async () => {
    // No sender lookup may run: a forged From header proves nothing.
    await processInboundEmail({ ...email, to: ["hiring@updates.example.com"] }, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: null, applicationId: null, direction: "inbound" }),
    );
    expect(mocks.notifyInboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: null, jobId: null }),
    );
  });

  it("links a message without a token to the one candidate who sent it", async () => {
    mocks.selectResults.push(
      [{ id: "candidate-1", firstName: "Ava", lastName: "Thompson" }],
      [{ id: "application-1", jobId: "job-1" }],
    );

    await processInboundEmail({ ...email, to: ["hiring@updates.example.com"], senderAuthenticated: true }, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: "candidate-1", applicationId: "application-1", direction: "inbound" }),
    );
    expect(mocks.notifyInboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: "candidate-1", jobId: "job-1", candidateName: "Ava Thompson" }),
    );
  });

  it("links only the candidate, not a guessed job, when the sender has several applications", async () => {
    mocks.selectResults.push(
      [{ id: "candidate-1", firstName: "Ava", lastName: "Thompson" }],
      [
        { id: "application-1", jobId: "job-1" },
        { id: "application-2", jobId: "job-2" },
      ],
    );

    await processInboundEmail({ ...email, to: ["hiring@updates.example.com"], senderAuthenticated: true }, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: "candidate-1", applicationId: null, direction: "inbound" }),
    );
  });

  it("does not guess when two candidates share the sender address", async () => {
    mocks.selectResults.push([
      { id: "candidate-1", firstName: "Ava", lastName: "Thompson" },
      { id: "candidate-2", firstName: "Ava", lastName: "Thomson" },
    ]);

    await processInboundEmail({ ...email, to: ["hiring@updates.example.com"], senderAuthenticated: true }, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: null, applicationId: null, direction: "inbound" }),
    );
  });

  it("falls back to the sender when the token matches no application", async () => {
    mocks.selectResults.push(
      [],
      [{ id: "candidate-1", firstName: "Ava", lastName: "Thompson" }],
      [],
    );

    await processInboundEmail({ ...email, senderAuthenticated: true }, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: "candidate-1", applicationId: null, direction: "inbound" }),
    );
  });

  it("does not duplicate a provider retry already recorded for the workspace", async () => {
    mocks.selectResults.push(
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      [{ id: "message-1", threadId: "thread-1" }],
    );

    await processInboundEmail(email, "workspace-1");

    expect(mocks.notifyInboundEmail).not.toHaveBeenCalled();
  });

  it("repairs attachments when the provider retries after message commit", async () => {
    mocks.selectResults.push(
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      [{ id: "message-1", threadId: "thread-1" }],
      [],
    );
    const { storage } = await import("@/lib/storage");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await processInboundEmail(
      {
        ...email,
        attachments: [
          {
            filename: "resume.pdf",
            contentType: "application/pdf",
            content: Buffer.from("resume"),
          },
        ],
      },
      "workspace-1",
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.mocked(storage.put)).toHaveBeenCalledWith(
      expect.stringContaining("provider-message-1"),
      expect.any(Buffer),
      "application/pdf",
    );
    expect(mocks.values).toHaveBeenCalledWith([
      expect.objectContaining({
        workspaceId: "workspace-1",
        messageId: "message-1",
        storageKey: expect.stringContaining("provider-message-1"),
      }),
    ]);
  });

  it("resolves the existing canonical thread when messageId is new", async () => {
    mocks.selectResults.push(
      // Application routed by the plus-address token.
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      // No message with this provider messageId exists yet.
      [],
      // Contextual canonical-thread lookup: same candidate, application,
      // normalized subject and open status.
      [{ id: "thread-existing", conversationId: "conversation-existing" }],
    );

    await processInboundEmail(email, "workspace-1");

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        threadId: "thread-existing",
        candidateId: "candidate-1",
        applicationId: "application-1",
        messageId: "provider-message-1",
      }),
    );
    expect(mocks.notifyInboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        candidateId: "candidate-1",
        threadId: "thread-existing",
      }),
    );
  });

  it("rejects untrusted inbound attachments (size/type/filename) and stores only valid ones", async () => {
    mocks.selectResults.push(
      [{ id: "application-1", candidateId: "candidate-1", jobId: "job-1" }],
      [],
    );

    const { storage } = await import("@/lib/storage");
    const malicious = {
      ...email,
      attachments: [
        {
          filename: "../../evil.exe",
          contentType: "application/x-msdownload",
          content: Buffer.alloc(10),
        },
        {
          filename: "too-big.pdf",
          contentType: "application/pdf",
          content: Buffer.alloc(30 * 1024 * 1024),
        },
        {
          filename: "ok.pdf",
          contentType: "application/pdf",
          content: Buffer.alloc(10),
        },
      ],
    };

    await processInboundEmail(malicious, "workspace-1");

    expect(vi.mocked(storage.put)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(storage.put)).toHaveBeenCalledWith(
      expect.stringContaining("ok.pdf"),
      expect.any(Buffer),
      "application/pdf",
    );
  });
});
