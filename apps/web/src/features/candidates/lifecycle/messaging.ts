import "server-only";

import { and, asc, eq, inArray, or } from "drizzle-orm";

import {
  candidateMessages,
  db,
  mailAttachments,
  mailIdempotencyKeys,
  mailMessages,
  mailThreads,
  mailUnificationMigrations,
} from "@harly/db";

import { isMailOfCandidate } from "@/features/portal/mail-visibility";

import {
  cascade,
  excluded,
  handled,
  byRetention,
  type CandidateLifecycle,
  type CandidateRef,
  type Executor,
} from "./contract";
import { stringField } from "./values";

function linkedMessages(ref: CandidateRef, applicationIds: readonly string[]) {
  return and(
    eq(mailMessages.workspaceId, ref.workspaceId),
    or(
      eq(mailMessages.candidateId, ref.candidateId),
      applicationIds.length > 0
        ? inArray(mailMessages.applicationId, [...applicationIds])
        : undefined,
    ),
  );
}

async function legacyMessages(executor: Executor, ref: CandidateRef) {
  return executor
    .select({ id: candidateMessages.id, attachments: candidateMessages.attachments })
    .from(candidateMessages)
    .where(
      and(
        eq(candidateMessages.workspaceId, ref.workspaceId),
        eq(candidateMessages.candidateId, ref.candidateId),
      ),
    );
}

const attachmentKeys = (rows: { attachments: unknown }[]) =>
  rows.flatMap((row) =>
    Array.isArray(row.attachments)
      ? row.attachments.flatMap((attachment) => stringField(attachment, "storageKey") ?? [])
      : [],
  );

/** What erasure removes: by candidate or application, with the threads holding them. */
async function erasedMail(executor: Executor, ref: CandidateRef, applicationIds: readonly string[]) {
  const messages = await executor
    .select({ id: mailMessages.id, threadId: mailMessages.threadId })
    .from(mailMessages)
    .where(linkedMessages(ref, applicationIds));
  const threads = await executor
    .select({ id: mailThreads.id })
    .from(mailThreads)
    .where(
      and(
        eq(mailThreads.workspaceId, ref.workspaceId),
        or(
          eq(mailThreads.candidateId, ref.candidateId),
          applicationIds.length > 0
            ? inArray(mailThreads.applicationId, [...applicationIds])
            : undefined,
        ),
      ),
    );
  return {
    messageIds: messages.map((row) => row.id),
    threadIds: [...new Set([...threads.map((row) => row.id), ...messages.map((row) => row.threadId)])],
  };
}

/** Correspondence with the candidate, in the mailbox and in the earlier message store. */
export const messagingLifecycle: CandidateLifecycle = {
  domain: "messaging",
  tables: {
    mail_threads: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("thread headers; the messages are exported"),
    },
    mail_messages: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: handled,
    },
    mail_attachments: {
      merge: excluded("belongs to a message"),
      anonymize: cascade("mail_attachments_message_id_mail_messages_id_fk"),
      erase: cascade("mail_attachments_message_id_mail_messages_id_fk"),
      export: excluded("attachment files"),
    },
    mail_idempotency_keys: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("send bookkeeping"),
    },
    mail_unification_migrations: {
      merge: excluded("maps one message store onto the other"),
      anonymize: cascade("mail_unification_migrations_candidate_message_id_candidate_mess"),
      erase: handled,
      export: excluded("migration bookkeeping"),
    },
    candidate_messages: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_messages_candidate_id_candidates_id_fk"),
      export: excluded("earlier message store, migrated into mail messages"),
    },
  },
  storageKeys: {
    async erase({ executor, workspaceId, candidateId, applicationIds }) {
      const ref = { workspaceId, candidateId };
      const attachments = await executor
        .select({ storageKey: mailAttachments.storageKey })
        .from(mailAttachments)
        .innerJoin(
          mailMessages,
          and(eq(mailMessages.id, mailAttachments.messageId), eq(mailMessages.workspaceId, workspaceId)),
        )
        .where(and(eq(mailAttachments.workspaceId, workspaceId), linkedMessages(ref, applicationIds)));
      const legacy = await legacyMessages(executor, ref);
      const { messageIds, threadIds } = await erasedMail(executor, ref, applicationIds);
      return {
        keys: [
          ...attachments.map((row) => row.storageKey),
          ...attachmentKeys(legacy).filter((key) => key.startsWith(`mailboxes/${workspaceId}/`)),
        ],
        stats: {
          legacyMessages: legacy.length,
          mailAttachments: attachments.length,
          mailMessages: messageIds.length,
          mailThreads: threadIds.length,
        },
      };
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx.update(candidateMessages).set({ candidateId: survivorId }).where(and(eq(candidateMessages.workspaceId, workspaceId), eq(candidateMessages.candidateId, duplicateId)));
    await tx.update(mailThreads).set({ candidateId: survivorId }).where(and(eq(mailThreads.workspaceId, workspaceId), eq(mailThreads.candidateId, duplicateId)));
    await tx.update(mailMessages).set({ candidateId: survivorId }).where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.candidateId, duplicateId)));
    await tx.update(mailIdempotencyKeys).set({ candidateId: survivorId }).where(and(eq(mailIdempotencyKeys.workspaceId, workspaceId), eq(mailIdempotencyKeys.candidateId, duplicateId)));
  },
  async erase({ tx, workspaceId, candidateId, applicationIds }) {
    const ref = { workspaceId, candidateId };
    const legacyIds = (await legacyMessages(tx, ref)).map((row) => row.id);
    const { messageIds, threadIds } = await erasedMail(tx, ref, applicationIds);
    if (legacyIds.length > 0 || messageIds.length > 0) {
      await tx
        .delete(mailUnificationMigrations)
        .where(
          and(
            eq(mailUnificationMigrations.workspaceId, workspaceId),
            or(
              legacyIds.length > 0 ? inArray(mailUnificationMigrations.candidateMessageId, legacyIds) : undefined,
              messageIds.length > 0 ? inArray(mailUnificationMigrations.mailMessageId, messageIds) : undefined,
            ),
          ),
        );
    }
    if (threadIds.length > 0 || messageIds.length > 0) {
      await tx
        .delete(mailIdempotencyKeys)
        .where(
          and(
            eq(mailIdempotencyKeys.workspaceId, workspaceId),
            or(
              threadIds.length > 0 ? inArray(mailIdempotencyKeys.threadId, threadIds) : undefined,
              messageIds.length > 0 ? inArray(mailIdempotencyKeys.mailMessageId, messageIds) : undefined,
              eq(mailIdempotencyKeys.candidateId, candidateId),
              applicationIds.length > 0 ? inArray(mailIdempotencyKeys.applicationId, applicationIds) : undefined,
            ),
          ),
        );
    }
    await tx.delete(mailMessages).where(linkedMessages(ref, applicationIds));
    await tx
      .delete(mailThreads)
      .where(
        and(
          eq(mailThreads.workspaceId, workspaceId),
          or(
            eq(mailThreads.candidateId, candidateId),
            applicationIds.length > 0 ? inArray(mailThreads.applicationId, applicationIds) : undefined,
            threadIds.length > 0 ? inArray(mailThreads.id, threadIds) : undefined,
          ),
        ),
      );
  },
  async export({ workspaceId, candidateId, addresses }) {
    const rows = await db
      .select({
        direction: mailMessages.direction,
        messageId: mailMessages.messageId,
        fromEmail: mailMessages.fromEmail,
        toEmails: mailMessages.toEmails,
        subject: mailMessages.subject,
        textBody: mailMessages.textBody,
        receivedAt: mailMessages.receivedAt,
      })
      .from(mailMessages)
      .where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.candidateId, candidateId)))
      .orderBy(asc(mailMessages.receivedAt), asc(mailMessages.createdAt), asc(mailMessages.id));
    const own = new Set(addresses.map((address) => address.toLowerCase()));
    const theirs = rows.filter((row) => isMailOfCandidate(row, own));
    return {
      messages: theirs.map(({ direction, fromEmail, toEmails, subject, textBody, receivedAt }) => ({
        direction,
        fromEmail,
        toEmails,
        subject,
        textBody,
        receivedAt,
      })),
      // Mail between teammates about them is not handed over by itself, but its
      // existence is not hidden: a person can ask the team for it.
      messagesNotIncluded: rows.length - theirs.length,
    };
  },
};
