import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import { candidates, db, mailIdempotencyKeys, mailMessages, mailThreads } from "@harly/db";

import { createLocalizedPortalNotification } from "@/features/portal/notify";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import type { getTranslations } from "@/i18n/server";
import { getWorkspaceEmailSender } from "@/lib/email";
import { findBlockingSuppression } from "@/lib/email/suppression";
import { createLogger } from "@/lib/logger";
import {
  canonicalSendFailureMessage,
  conflictResult,
  isMailDeliveryConflictError,
  type MailDeliveryConflictCode,
  SuppressedRecipientError,
} from "@/lib/mail/delivery-state";
import {
  completeLegacyMailDelivery,
  failLegacyMailDelivery,
  reserveLegacyMailDelivery,
} from "@/lib/mail/legacy-delivery";
import { fileSentCopy, sendThroughMailbox } from "@/lib/mail/mailbox-smtp";
import { bareAddress, sendCanonicalEmail } from "@/lib/mail/send-canonical-email";
import { getMailboxConfig } from "@/lib/mailbox/config";

import { PORTAL_MESSAGE_NOTIFICATION, teamMessageId } from "./portal-thread";

const log = createLogger("portal-reply");

/** Stored as the sender when no email sender exists. Never shown to the candidate. */
const PORTAL_ONLY_FROM = "portal@portal.invalid";

type Translate = Awaited<ReturnType<typeof getTranslations>>;

export type PortalReplyInput = {
  workspaceId: string;
  authorId: string;
  workspaceName: string;
  thread: { id: string; candidateId: string; applicationId: string; subject: string };
  body: string;
  html?: string;
  subject?: string;
  idempotencyKey: string;
};

export type PortalReplyResult =
  | {
      ok: true;
      threadId: string;
      emailed: boolean;
      sentCopySaved?: boolean;
      /** Why a candidate with an address was not emailed. */
      warning?: string;
    }
  | { ok: false; error: string; code?: MailDeliveryConflictCode };

/**
 * The message the candidate already reads whose email never went out: sending
 * the same words again emails it rather than posting it twice.
 */
async function unsentTwin(workspaceId: string, threadId: string, body: string, subject: string) {
  const [last] = await db
    .select({
      messageId: mailMessages.messageId,
      direction: mailMessages.direction,
      body: mailMessages.textBody,
      subject: mailMessages.subject,
    })
    .from(mailMessages)
    .where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.threadId, threadId)))
    .orderBy(desc(mailMessages.receivedAt))
    .limit(1);
  if (!last?.messageId || last.direction !== "outbound" || last.body !== body || last.subject !== subject) return null;
  const [unsent] = await db
    .select({ id: mailIdempotencyKeys.id })
    .from(mailIdempotencyKeys)
    .where(
      and(
        eq(mailIdempotencyKeys.workspaceId, workspaceId),
        eq(mailIdempotencyKeys.messageId, last.messageId),
        inArray(mailIdempotencyKeys.status, ["failed", "unknown"]),
      ),
    )
    .limit(1);
  return unsent ? last.messageId : null;
}

/**
 * A team answer on a portal conversation. The message is stored first, so the
 * candidate reads it in the portal whatever happens to email; then the same
 * message, under the same Message-ID, is emailed if the workspace can send.
 *
 * The caller has checked permission and that the thread is in scope.
 */
export async function replyToPortalThread(input: PortalReplyInput, t: Translate): Promise<PortalReplyResult> {
  const { workspaceId, thread, body, idempotencyKey } = input;
  const { candidateId, applicationId } = thread;
  const [candidate] = await db
    .select({ email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId), isNull(candidates.deletedAt)))
    .limit(1);
  if (!candidate) return { ok: false as const, error: t("actions.candidateNoLongerActive") };
  const to = candidate.email;

  const baseSubject = input.subject ?? thread.subject;
  const subject = /^re:/i.test(baseSubject) ? baseSubject : `Re: ${baseSubject}`;
  const messageId =
    (await unsentTwin(workspaceId, thread.id, body, subject)) ??
    teamMessageId(applicationId, [idempotencyKey, body, input.html ?? "", subject]);
  const mailbox = await getMailboxConfig(workspaceId);
  const sender = mailbox ? null : await getWorkspaceEmailSender(workspaceId, input.authorId).catch(() => null);
  const from = mailbox?.address ?? (sender?.from ? bareAddress(sender.from) : PORTAL_ONLY_FROM);

  await db.transaction(async (tx) => {
    const now = new Date();
    const [created] = await tx
      .insert(mailMessages)
      .values({
        workspaceId,
        threadId: thread.id,
        candidateId,
        applicationId,
        messageId,
        direction: "outbound",
        fromEmail: from,
        toEmails: [to],
        subject,
        textBody: body,
        receivedAt: now,
        readAt: now,
      })
      .onConflictDoNothing({ target: [mailMessages.workspaceId, mailMessages.messageId] })
      .returning({ id: mailMessages.id });
    if (!created) return;
    await tx
      .update(mailThreads)
      .set({ lastMessageAt: sql`greatest(${mailThreads.lastMessageAt}, ${now.toISOString()}::timestamptz)` })
      .where(and(eq(mailThreads.id, thread.id), eq(mailThreads.workspaceId, workspaceId)));
    await createLocalizedPortalNotification({
      workspaceId,
      candidateId,
      type: PORTAL_MESSAGE_NOTIFICATION,
      params: { company: input.workspaceName },
      href: `/portal/applications/${applicationId}#messages`,
      metadata: { applicationId },
      database: tx,
    });
  });

  const posted = { ok: true as const, threadId: thread.id };
  if (!mailbox && !sender) return { ...posted, emailed: false };
  const blocked = isSampleEmailAddress(to)
    ? "sample"
    : (await findBlockingSuppression(workspaceId, [to], "transactional"))?.reason;
  if (blocked) {
    return {
      ...posted,
      emailed: false,
      warning:
        blocked === "sample"
          ? t("portalReply.notEmailed")
          : canonicalSendFailureMessage(new SuppressedRecipientError(blocked), t),
    };
  }
  // One delivery per compose: a retry reuses it, sending again on purpose does not.
  const deliveryKey = `portal:${createHash("sha256").update(`${messageId}\n${idempotencyKey}`).digest("hex")}`;
  const [previous] = await db
    .select({ messageId: mailMessages.messageId, references: mailMessages.references })
    .from(mailMessages)
    .where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.threadId, thread.id), ne(mailMessages.messageId, messageId), sql`${mailMessages.receivedAt} <= (select m.received_at from mail_messages m where m.workspace_id = ${workspaceId} and m.message_id = ${messageId})`))
    .orderBy(desc(mailMessages.receivedAt))
    .limit(1);
  const inReplyTo = previous?.messageId ?? undefined;
  const failed = { ok: false as const, error: t("portalReply.emailFailed") };

  if (mailbox) {
    const delivery = await reserveLegacyMailDelivery({
      workspaceId,
      idempotencyKey: deliveryKey,
      payload: { threadId: thread.id, body, subject },
      candidateId,
      applicationId,
      threadId: thread.id,
      messageId,
    });
    if (delivery.kind === "replay") return { ...posted, emailed: true };
    if (delivery.kind === "unknown") return conflictResult("delivery_unknown", t);
    if (delivery.kind === "in_progress") return conflictResult("delivery_in_progress", t);
    const reply = { to, subject, text: body, html: input.html, inReplyTo, messageId };
    try {
      const sentId = await sendThroughMailbox(mailbox, reply);
      const [saved] = await db
        .select({ id: mailMessages.id })
        .from(mailMessages)
        .where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.messageId, messageId)))
        .limit(1);
      await completeLegacyMailDelivery({ id: delivery.id, threadId: thread.id, mailMessageId: saved!.id, providerMessageId: sentId });
      return { ...posted, emailed: true, sentCopySaved: await fileSentCopy(mailbox, reply) };
    } catch (error) {
      await failLegacyMailDelivery(delivery.id, error);
      log.error(error, "portal reply could not be emailed from the mailbox");
      return failed;
    }
  }

  try {
    await sendCanonicalEmail({
      workspaceId,
      idempotencyKey: deliveryKey,
      messageId,
      threadId: thread.id,
      candidateId,
      applicationId,
      toEmail: to,
      subject,
      textBody: body,
      htmlBody: input.html ?? null,
      inReplyTo,
      references: inReplyTo ? [previous?.references, inReplyTo].filter(Boolean).join(" ") : null,
      sourceHint: "smtp",
      authorId: input.authorId,
    });
    return { ...posted, emailed: true };
  } catch (error) {
    if (isMailDeliveryConflictError(error)) return conflictResult(error.code, t);
    log.error(error, "portal reply could not be emailed");
    return failed;
  }
}
