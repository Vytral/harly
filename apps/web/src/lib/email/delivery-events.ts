import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import type { ResendDeliveryEvent } from "@harly/emails";

import { db, emailOutbox, mailIdempotencyKeys, mailMessages } from "@harly/db";

import { createLogger } from "@/lib/logger";
import { notifyEmailDeliveryProblem } from "@/server/notify/inbox";
import { announceDeliveryFailure } from "@/server/events/product-events";

import { outboxMessageId } from "./message-id";
import { addSuppression } from "./suppression";

const log = createLogger("email-delivery-events");

export type DeliveryEventOutcome =
  | { handled: true; workspaceId: string }
  | { handled: false };

type LocatedMessage = {
  workspaceId: string;
  outboxId: string | null;
  actorId: string | null;
  /** Message-ID under which the conversation record was stored. */
  mailMessageKey: string | null;
  mailMessageUuid: string | null;
  recipient: string | null;
};

function firstRecipient(payload: unknown): string | null {
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of ["candidateEmail", "to", "recipientEmail"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

async function locate(
  event: ResendDeliveryEvent,
  workspaceId: string | null,
): Promise<LocatedMessage | null> {
  const [outbox] = await db
    .select({
      id: emailOutbox.id,
      workspaceId: emailOutbox.workspaceId,
      actorId: emailOutbox.actorId,
      payload: emailOutbox.payload,
    })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.providerMessageId, event.providerMessageId),
        workspaceId ? eq(emailOutbox.workspaceId, workspaceId) : undefined,
      ),
    )
    .limit(1);
  if (outbox) {
    return {
      workspaceId: outbox.workspaceId,
      outboxId: outbox.id,
      actorId: outbox.actorId,
      mailMessageKey: outboxMessageId(outbox.id),
      mailMessageUuid: null,
      recipient: firstRecipient(outbox.payload),
    };
  }
  // Composer sends do not use the outbox: their provider id lives on the idempotency key.
  const [composed] = await db
    .select({
      workspaceId: mailIdempotencyKeys.workspaceId,
      mailMessageId: mailIdempotencyKeys.mailMessageId,
    })
    .from(mailIdempotencyKeys)
    .where(
      and(
        eq(mailIdempotencyKeys.providerMessageId, event.providerMessageId),
        workspaceId ? eq(mailIdempotencyKeys.workspaceId, workspaceId) : undefined,
      ),
    )
    .limit(1);
  if (!composed) return null;
  return {
    workspaceId: composed.workspaceId,
    outboxId: null,
    actorId: null,
    mailMessageKey: null,
    mailMessageUuid: composed.mailMessageId,
    recipient: null,
  };
}

/**
 * Apply a bounce or complaint to the message it is about: mark the outbox row
 * and the conversation record, stop emailing a permanently failing address and
 * tell the sender and the admins. Idempotent: the provider redelivers events,
 * and a second delivery changes nothing and notifies nobody again.
 *
 * `workspaceId` narrows the lookup when the webhook URL names a workspace.
 */
export async function applyDeliveryEvent(
  event: ResendDeliveryEvent,
  workspaceId: string | null,
): Promise<DeliveryEventOutcome> {
  const located = await locate(event, workspaceId);
  if (!located) {
    log.info({ providerMessageId: event.providerMessageId }, "delivery event for an unknown message");
    return { handled: false };
  }

  const recipient = located.recipient ?? event.recipients[0] ?? null;
  const status = event.kind === "bounced" ? "bounced" : "complained";

  if (located.outboxId) {
    await db
      .update(emailOutbox)
      .set({ status, lastError: event.detail ?? (status === "bounced" ? "The recipient's mail server rejected the message." : "The recipient marked the message as spam.") })
      .where(
        and(
          eq(emailOutbox.id, located.outboxId),
          eq(emailOutbox.workspaceId, located.workspaceId),
          inArray(emailOutbox.status, ["sent", "bounced"]),
        ),
      );
  }

  const messageFilter = located.mailMessageUuid
    ? eq(mailMessages.id, located.mailMessageUuid)
    : located.mailMessageKey
      ? eq(mailMessages.messageId, located.mailMessageKey)
      : null;
  if (messageFilter) {
    await db
      .update(mailMessages)
      .set({ deliveryStatus: status, deliveryDetail: event.detail })
      .where(and(eq(mailMessages.workspaceId, located.workspaceId), messageFilter));
  }

  if (recipient && event.permanent) {
    await addSuppression({
      workspaceId: located.workspaceId,
      email: recipient,
      reason: event.kind === "bounced" ? "bounce" : "complaint",
      detail: event.detail,
      outboxId: located.outboxId,
    });
  }

  await announceDeliveryFailure({
    workspaceId: located.workspaceId,
    outboxId: located.outboxId,
    mailMessageId: located.mailMessageUuid,
    problem: status,
  });

  await notifyEmailDeliveryProblem({
    workspaceId: located.workspaceId,
    outboxId: located.outboxId ?? event.providerMessageId,
    problem: event.kind === "bounced" ? "bounced" : "complained",
    recipientEmail: recipient,
    actorId: located.actorId,
    detail: event.detail,
  });
  return { handled: true, workspaceId: located.workspaceId };
}
