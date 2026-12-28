import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";

import {
  db,
  mailAttachments,
  mailMessages,
  mailThreads,
  type NewMailMessage,
} from "@harly/db";
import { redactCandidateLinks } from "@/lib/candidate-link-redaction";

export type MailSource = "imap" | "legacy-webhook" | "provider" | "smtp";

export type CanonicalAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
  size?: number;
  storageKey?: string;
};

export type CanonicalThreadInput = {
  workspaceId: string;
  threadId?: string | null;
  source: MailSource;
  mailboxId?: string | null;
  subject: string;
  participantEmail?: string | null;
  candidateId?: string | null;
  applicationId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  receivedAt: Date;
};

export type CanonicalMessageInput = CanonicalThreadInput & {
  messageId?: string | null;
  imapUid?: number | null;
  direction: "inbound" | "outbound";
  fromEmail: string;
  toEmails: string[];
  textBody: string;
  htmlBody?: string | null;
  readAt?: Date | null;
  attachments?: CanonicalAttachment[];
  /** Runs in the transaction that inserts the message, only for a new one. */
  onStored?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    stored: { id: string; threadId: string },
  ) => Promise<void>;
};

export function normalizeMailSubject(subject: string) {
  return subject
    .trim()
    .replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase() || "(no subject)";
}

export function normalizeFingerprintBody(body: string) {
  return body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    // Only from the start of a run of spaces, or each space is tried again.
    .map((line) => line.replace(/(?<![ \t])[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

export function legacyMailFingerprint(input: {
  workspaceId: string;
  candidateId: string;
  applicationId?: string | null;
  direction: "inbound" | "outbound";
  fromEmail?: string | null;
  toEmails: string[];
  subject: string;
  body: string;
  createdAt: Date;
}) {
  const payload = {
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    applicationId: input.applicationId ?? null,
    direction: input.direction,
    fromEmail: input.fromEmail?.trim().toLowerCase() ?? null,
    toEmails: [...new Set(input.toEmails.map((email) => email.trim().toLowerCase()))].sort(),
    subject: normalizeMailSubject(input.subject),
    body: normalizeFingerprintBody(input.body),
    createdAt: new Date(Math.floor(input.createdAt.getTime() / 60_000) * 60_000).toISOString(),
  };
  const canonical = JSON.stringify(payload);
  return `legacy:${createHash("sha256").update(canonical).digest("hex")}`;
}

function referenceIds(input: Pick<CanonicalThreadInput, "inReplyTo" | "references">) {
  return [input.inReplyTo, ...(input.references ?? "").split(/\s+/)]
    .filter((value): value is string => Boolean(value));
}

async function threadIdForReferences(
  workspaceId: string,
  input: Pick<CanonicalThreadInput, "inReplyTo" | "references">,
) {
  const ids = referenceIds(input);
  if (ids.length === 0) return null;
  const [row] = await db
    .select({ id: mailThreads.id })
    .from(mailMessages)
    .innerJoin(
      mailThreads,
      and(
        eq(mailThreads.id, mailMessages.threadId),
        eq(mailThreads.workspaceId, workspaceId),
      ),
    )
    .where(and(eq(mailMessages.workspaceId, workspaceId), inArray(mailMessages.messageId, ids)))
    .orderBy(desc(mailMessages.createdAt))
    .limit(1);
  return row?.id ?? null;
}

export async function findOrCreateCanonicalThread(input: CanonicalThreadInput) {
  if (input.threadId) {
    const [thread] = await db.select({ id: mailThreads.id, conversationId: mailThreads.conversationId })
      .from(mailThreads)
      .where(and(eq(mailThreads.id, input.threadId), eq(mailThreads.workspaceId, input.workspaceId)))
      .limit(1);
    if (!thread) throw new Error("Mail thread does not belong to this workspace.");
    return thread;
  }

  const relatedThreadId = await threadIdForReferences(input.workspaceId, input);
  if (relatedThreadId) {
    const [thread] = await db
      .select({ id: mailThreads.id, conversationId: mailThreads.conversationId })
      .from(mailThreads)
      .where(
        and(
          eq(mailThreads.id, relatedThreadId),
          eq(mailThreads.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    if (thread) return thread;
  }

  const [existing] = await db
    .select({ id: mailThreads.id, conversationId: mailThreads.conversationId })
    .from(mailThreads)
    .where(
      and(
        eq(mailThreads.workspaceId, input.workspaceId),
        // Without headers to follow, a message joins an open conversation only
        // when it is the same candidate (and the same application, or none on
        // both sides) with the same subject. An unlinked sender never matches by
        // subject: two strangers writing "Hello" are not one conversation.
        input.candidateId
          ? and(
              eq(mailThreads.candidateId, input.candidateId),
              input.applicationId
                ? eq(mailThreads.applicationId, input.applicationId)
                : isNull(mailThreads.applicationId),
            )
          : sql`false`,
        eq(mailThreads.normalizedSubject, normalizeMailSubject(input.subject)),
        eq(mailThreads.status, "open"),
      ),
    )
    .orderBy(desc(mailThreads.lastMessageAt))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(mailThreads)
    .values({
      workspaceId: input.workspaceId,
      mailboxId: input.mailboxId ?? null,
      source: input.source,
      conversationId: randomUUID(),
      subject: input.subject || "(No subject)",
      normalizedSubject: normalizeMailSubject(input.subject),
      participantEmail: input.participantEmail ?? null,
      candidateId: input.candidateId ?? null,
      applicationId: input.applicationId ?? null,
      lastMessageAt: input.receivedAt,
    })
    .returning({ id: mailThreads.id, conversationId: mailThreads.conversationId });
  return created;
}

/** Drop the thread opened for a message that was then not stored in it. */
export async function deleteThreadIfEmpty(workspaceId: string, threadId: string) {
  await db.delete(mailThreads).where(
    and(
      eq(mailThreads.id, threadId),
      eq(mailThreads.workspaceId, workspaceId),
      notExists(
        db.select({ id: mailMessages.id })
          .from(mailMessages)
          .where(
            and(
              eq(mailMessages.threadId, threadId),
              eq(mailMessages.workspaceId, workspaceId),
            ),
          ),
      ),
    ),
  );
}

export async function insertCanonicalMessage(input: CanonicalMessageInput) {
  const existing = input.messageId
    ? (await db.select({ id: mailMessages.id, threadId: mailMessages.threadId })
        .from(mailMessages)
        .where(and(eq(mailMessages.workspaceId, input.workspaceId), eq(mailMessages.messageId, input.messageId)))
        .limit(1))[0]
    : undefined;
  if (existing) return { messageId: existing.id, threadId: existing.threadId, duplicate: true };

  const thread = await findOrCreateCanonicalThread(input);
  const values: NewMailMessage = {
    workspaceId: input.workspaceId,
    threadId: thread.id,
    candidateId: input.candidateId ?? null,
    applicationId: input.applicationId ?? null,
    imapUid: input.imapUid ?? null,
    messageId: input.messageId ?? null,
    inReplyTo: input.inReplyTo ?? null,
    references: input.references ?? null,
    direction: input.direction,
    fromEmail: input.fromEmail,
    toEmails: input.toEmails,
    subject: input.subject || "(No subject)",
    textBody: redactCandidateLinks(input.textBody),
    htmlBody: redactCandidateLinks(input.htmlBody ?? null),
    receivedAt: input.receivedAt,
    readAt: input.readAt ?? null,
  };

  const insertMessage = (executor: Pick<typeof db, "insert">) => {
    const insert = executor.insert(mailMessages).values(values);
    const returned = { id: mailMessages.id, threadId: mailMessages.threadId };
    return input.messageId
      ? insert
          .onConflictDoNothing({
            target: [mailMessages.workspaceId, mailMessages.messageId],
          })
          .returning(returned)
      : insert.returning(returned);
  };
  const { onStored } = input;
  const createdRows = onStored
    ? await db
        .transaction(async (tx) => {
          const rows = await insertMessage(tx);
          if (rows[0]) await onStored(tx, rows[0]);
          return rows;
        })
        .catch(async (error: unknown) => {
          await deleteThreadIfEmpty(input.workspaceId, thread.id).catch(() => undefined);
          throw error;
        })
    : await insertMessage(db);
  const [created] = createdRows;
  if (!created) {
    // A concurrent delivery can create a second empty thread before the
    // unique message identity wins. Remove only the empty thread created by
    // this attempt; never touch a thread that contains a message.
    await deleteThreadIfEmpty(input.workspaceId, thread.id);
    // Return the row that won the race: its UUID (not the provider
    // Message-ID) is what callers use for attachments and links, and its
    // thread is the one that actually holds the message.
    const [winner] = input.messageId
      ? await db
          .select({ id: mailMessages.id, threadId: mailMessages.threadId })
          .from(mailMessages)
          .where(
            and(
              eq(mailMessages.workspaceId, input.workspaceId),
              eq(mailMessages.messageId, input.messageId),
            ),
          )
          .limit(1)
      : [];
    if (!winner) {
      throw new Error("Mail message insert conflicted but no existing message was found.");
    }
    return { messageId: winner.id, threadId: winner.threadId, duplicate: true };
  }
  if (input.attachments?.length) {
    await db.insert(mailAttachments).values(input.attachments.map((attachment) => ({
      workspaceId: input.workspaceId,
      messageId: created.id,
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size ?? attachment.content.byteLength,
      storageKey: attachment.storageKey ?? `mail-inline:${created.id}:${attachment.filename}`,
    })));
  }
  await db
    .update(mailThreads)
    .set({
      lastMessageAt: input.receivedAt,
      ...(input.direction === "inbound" && !input.readAt
        ? { unreadCount: sql`${mailThreads.unreadCount} + 1` }
        : {}),
    })
    .where(
      and(
        eq(mailThreads.id, thread.id),
        eq(mailThreads.workspaceId, input.workspaceId),
      ),
    );
  return { messageId: created.id, threadId: created.threadId, duplicate: false };
}
