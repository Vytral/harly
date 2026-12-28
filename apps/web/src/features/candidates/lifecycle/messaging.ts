import { isNull } from "drizzle-orm";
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
  type AccessSection,
  type CandidateLifecycle,
  type CandidateRef,
  type Executor,
} from "./contract";
import { accessColumns } from "./access-columns";
import { flagsOf, inOrder, listedSection } from "./access-section";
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
      accessExport: excluded("derived: thread headers; every message is exported with its subject"),
    },
    mail_messages: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: handled,
      accessExport: handled,
    },
    mail_attachments: {
      merge: excluded("belongs to a message"),
      anonymize: cascade("mail_attachments_message_id_mail_messages_id_fk"),
      erase: cascade("mail_attachments_message_id_mail_messages_id_fk"),
      export: excluded("attachment files"),
      accessExport: handled,
    },
    mail_idempotency_keys: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("send bookkeeping"),
      accessExport: excluded("work queue: send bookkeeping"),
    },
    mail_unification_migrations: {
      merge: excluded("maps one message store onto the other"),
      anonymize: cascade("mail_unification_migrations_candidate_message_id_candidate_mess"),
      erase: handled,
      export: excluded("migration bookkeeping"),
      accessExport: excluded("derived: maps one message store onto the other"),
    },
    candidate_messages: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_messages_candidate_id_candidates_id_fk"),
      export: excluded("earlier message store, migrated into mail messages"),
      accessExport: handled,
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
  async export({ workspaceId, candidateId, mailAddresses }) {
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
    const theirs = rows.filter((row) => isMailOfCandidate(row, mailAddresses));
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
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds, addresses } = context;
    const ref = { workspaceId, candidateId };
    const own = new Set(addresses.map((address) => address.toLowerCase()));
    // Also what was filed in one of their threads under nobody.
    const theirThreads = db
      .select({ id: mailThreads.id })
      .from(mailThreads)
      .where(
        and(
          eq(mailThreads.workspaceId, workspaceId),
          or(eq(mailThreads.candidateId, candidateId), inArray(mailThreads.applicationId, applicationIds)),
        ),
      );
    const where = or(
      linkedMessages(ref, applicationIds),
      and(
        eq(mailMessages.workspaceId, workspaceId),
        isNull(mailMessages.candidateId),
        inArray(mailMessages.threadId, theirThreads),
      ),
    );
    // Messages of the earlier store that were never carried over to mail.
    const earlier = and(
      eq(candidateMessages.workspaceId, workspaceId),
      eq(candidateMessages.candidateId, candidateId),
      isNull(mailUnificationMigrations.candidateMessageId),
    );
    const earlierRows = () =>
      db
        .select({ message: candidateMessages })
        .from(candidateMessages)
        .leftJoin(mailUnificationMigrations, eq(mailUnificationMigrations.candidateMessageId, candidateMessages.id))
        .where(earlier)
        .orderBy(asc(candidateMessages.createdAt), asc(candidateMessages.id));
    const mail: AccessSection = {
      key: "messages",
      tables: ["mail_messages", "mail_attachments"],
      async list() {
        const rows = await db
          .select({
            id: mailMessages.id,
            applicationId: mailMessages.applicationId,
            direction: mailMessages.direction,
            messageId: mailMessages.messageId,
            fromEmail: mailMessages.fromEmail,
            toEmails: mailMessages.toEmails,
          })
          .from(mailMessages)
          .where(where)
          .orderBy(asc(mailMessages.receivedAt), asc(mailMessages.createdAt), asc(mailMessages.id));
        return rows.map((row) => ({
          id: row.id,
          flags: [...flagsOf(context, row), ...(isMailOfCandidate(row, own) ? [] : ["internal_mail" as const])],
        }));
      },
      async load(ids) {
        if (ids.length === 0) return [];
        const [rows, attachments] = await Promise.all([
          db
            .select(accessColumns(mailMessages))
            .from(mailMessages)
            .where(and(where, inArray(mailMessages.id, [...ids]))),
          db
            .select({ messageId: mailAttachments.messageId, filename: mailAttachments.filename })
            .from(mailAttachments)
            .where(and(eq(mailAttachments.workspaceId, workspaceId), inArray(mailAttachments.messageId, [...ids])))
            .orderBy(asc(mailAttachments.filename), asc(mailAttachments.id)),
        ]);
        return inOrder(
          ids,
          rows.map((row) => ({
            id: String(row.id),
            fields: {
              ...row,
              // The markup repeats the text; it is kept only when there is no text.
              htmlBody: row.textBody ? undefined : row.htmlBody,
              attachments: attachments.filter((file) => file.messageId === row.id).map((file) => file.filename),
            },
          })),
        );
      },
      async files() {
        const rows = await db
          .select({ messageId: mailAttachments.messageId, storageKey: mailAttachments.storageKey, name: mailAttachments.filename, size: mailAttachments.size })
          .from(mailAttachments)
          .innerJoin(mailMessages, and(eq(mailMessages.id, mailAttachments.messageId), eq(mailMessages.workspaceId, workspaceId)))
          .where(and(eq(mailAttachments.workspaceId, workspaceId), where))
          .orderBy(asc(mailMessages.receivedAt), asc(mailAttachments.id));
        return rows.map(({ messageId, ...file }) => ({ entryId: messageId, ...file }));
      },
    };
    return [
      mail,
      listedSection(
        context,
        "earlierMessages",
        ["candidate_messages"],
        async () =>
          (await earlierRows()).map(({ message }) => ({
            id: message.id,
            fields: Object.fromEntries(
              Object.keys(accessColumns(candidateMessages)).map((name) => [name, message[name as keyof typeof message]]),
            ),
          })),
        async () =>
          (await earlierRows()).flatMap(({ message }) =>
            (Array.isArray(message.attachments) ? message.attachments : []).flatMap((attachment) => {
              const storageKey = stringField(attachment, "storageKey");
              if (!storageKey?.startsWith(`mailboxes/${workspaceId}/`)) return [];
              const name = stringField(attachment, "filename") ?? stringField(attachment, "name") ?? "attachment";
              return [{ entryId: message.id, storageKey, name, size: null }];
            }),
          ),
      ),
    ];
  },
};
