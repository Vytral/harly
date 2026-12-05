import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The candidate page's Communication tab end to end, on a real database with a
// fake mail provider: what the team sends from Harly, the candidate's reply
// arriving through the Reply-To address (and through a plain email from their
// own address), and answering from the tab. The provider and the auth context
// are the only fakes.

const context = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
const provider = vi.hoisted(() => ({
  sent: [] as Array<{
    to: string;
    subject: string;
    text?: string;
    replyTo?: string;
    messageId?: string;
    headers?: Record<string, string>;
  }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn().mockResolvedValue(undefined),
  requireCandidatePermission: vi.fn().mockResolvedValue(undefined),
  getRolePolicy: vi.fn(async () => ({
    permissions: [],
    scope: { jobAccess: "all", departments: [], regions: [] },
  })),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: context.workspaceId },
    user: { id: context.userId, email: "conversation-it@example.test" },
  })),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getWorkspaceEmailSender: vi.fn(async () => ({
    from: "Harly Hiring <hiring@careers.example.test>",
    send: async (message: (typeof provider.sent)[number]) => {
      provider.sent.push(message);
      return { messageId: message.messageId ?? `<fake-${provider.sent.length}@provider.test>` };
    },
  })),
}));

import { db, workspaceSettings } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { replyMailboxThreadAction } from "@/features/mailbox/actions";
import { processInboundEmail } from "@/lib/email/inbound-processor";

import { sendCandidateMessage } from "./actions";
import { getCandidateProfile } from "./data";
import {
  conversationStatus,
  groupIntoConversations,
} from "./candidate-profile/conversation";
import { candidates } from "@harly/db";

const CANDIDATE_EMAIL = "ava.synthetic@mail.example.net";
const REPLY_DOMAIN = "replies.careers.example.test";

describe.skipIf(!runPipelineIntegration)("candidate Communication tab", () => {
  let fx: PipelineFixture;
  let candidateId: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    context.workspaceId = fx.workspaceId;
    context.userId = fx.userId;
    const created = await fx.addApplication({ stageId: fx.stages.applied!.id });
    candidateId = created.candidateId;
    await db
      .update(candidates)
      .set({ email: CANDIDATE_EMAIL })
      .where(eq(candidates.id, candidateId));
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      emailInboundEnabled: true,
      emailInboundProvider: "postmark",
      emailInboundReplyDomain: REPLY_DOMAIN,
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function conversations() {
    const profile = await getCandidateProfile(candidateId);
    expect(profile).not.toBeNull();
    return groupIntoConversations(profile!.messages);
  }

  it("shows a message sent from the candidate page, read, with a Reply-To that reaches the team", async () => {
    const result = await sendCandidateMessage({
      candidateId,
      workspaceId: fx.workspaceId,
      toEmail: CANDIDATE_EMAIL,
      subject: "Next steps",
      body: "Hi Ava, are you free to talk this week?",
      idempotencyKey: "compose-1",
    });
    expect(result).toMatchObject({ success: true, delivered: true });

    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.replyTo).toMatch(
      new RegExp(`^reply\\+[^@]+@${REPLY_DOMAIN.replaceAll(".", "\\.")}$`),
    );

    const [thread] = await conversations();
    expect(thread).toHaveLength(1);
    expect(thread![0]).toMatchObject({
      direction: "outbound",
      subject: "Next steps",
      read: true,
      toEmail: CANDIDATE_EMAIL,
    });
    expect(conversationStatus(thread!)).toBe("sent");
  });

  it("joins the candidate's reply to the same conversation, unread, even when the mail is HTML only", async () => {
    const [before] = await conversations();
    const sentMessageId = provider.sent[0]!.messageId!;

    await processInboundEmail(
      {
        messageId: "<reply-1@mail.example.net>",
        inReplyTo: sentMessageId,
        references: [sentMessageId],
        from: `Ava Synthetic <${CANDIDATE_EMAIL}>`,
        to: [provider.sent[0]!.replyTo!],
        subject: "Re: Next steps",
        textBody: "",
        htmlBody: "<p>Yes, Thursday works.</p><p>Ava</p>",
        attachments: [],
        receivedAt: new Date(Date.now() + 1_000),
      },
      fx.workspaceId,
    );

    const all = await conversations();
    expect(all).toHaveLength(1);
    const [thread] = all;
    expect(thread).toHaveLength(2);
    expect(thread![0]!.threadId).toBe(before![0]!.threadId);
    expect(thread![1]).toMatchObject({
      direction: "inbound",
      body: "Yes, Thursday works.\nAva",
      read: false,
    });
    expect(conversationStatus(thread!)).toBe("unread");
  });

  it("keeps a plain email from the candidate's own address on their record, in its own conversation", async () => {
    await processInboundEmail(
      {
        messageId: "<fresh-1@mail.example.net>",
        from: CANDIDATE_EMAIL,
        to: ["hiring@careers.example.test"],
        subject: "A question about benefits",
        textBody: "Is there a relocation budget?",
        attachments: [],
        receivedAt: new Date(Date.now() + 2_000),
        senderAuthenticated: true,
      },
      fx.workspaceId,
    );

    const all = await conversations();
    expect(all).toHaveLength(2);
    // The thread with the newest message comes first.
    expect(all[0]![0]!.subject).toBe("A question about benefits");
    expect(all[0]![0]!.direction).toBe("inbound");
  });

  it("answers from the tab on the same thread, as Re:, with the headers clients thread by", async () => {
    const all = await conversations();
    const original = all.find((thread) => thread[0]!.subject === "Next steps")!;
    const threadId = original[0]!.threadId!;
    const lastInbound = original[original.length - 1]!;
    expect(lastInbound.direction).toBe("inbound");

    const result = await replyMailboxThreadAction({
      threadId,
      body: "Great, Thursday at 10:00 then.",
      subject: "Next steps",
      idempotencyKey: "reply-1",
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });

    const sent = provider.sent[provider.sent.length - 1]!;
    expect(sent).toMatchObject({ to: CANDIDATE_EMAIL, subject: "Re: Next steps" });
    expect(sent.headers?.["In-Reply-To"]).toBe("<reply-1@mail.example.net>");
    expect(sent.headers?.References).toContain("<reply-1@mail.example.net>");

    const refreshed = (await conversations()).find((thread) => thread[0]!.threadId === threadId)!;
    expect(refreshed).toHaveLength(3);
    const answer = refreshed.find((message) => message.body.startsWith("Great, Thursday"));
    expect(answer).toMatchObject({ direction: "outbound", read: true });
    // Answering without opening the candidate's message leaves it unread until the tab marks it.
    expect(conversationStatus(refreshed)).toBe("unread");
  });
});
