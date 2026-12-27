import "server-only";

import type { db } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { inboundMessageHandlers } from "./handlers";

const log = createLogger("candidate-messages");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A message a candidate sent, just stored for the first time. Ids only. */
export type InboundCandidateMessage = {
  workspaceId: string;
  candidateId: string;
  applicationId?: string | null;
  threadId: string;
  /** `mail_messages.id`, not the Message-ID header. */
  messageId: string;
  channel: "mailbox" | "provider" | "portal";
  /** A first mailbox sync imports old mail: check this before acting on it. */
  receivedAt?: Date;
  /** Already read in the mail client it came from. */
  alreadyRead?: boolean;
  /** An automatic reply or a bounce, as far as the mail's headers say. */
  automatic?: boolean;
};

export type InboundMessageHandler = {
  name: string;
  /** May write. A failure undoes only what this handler wrote and is logged. */
  inTransaction?(tx: Tx, message: InboundCandidateMessage): Promise<void>;
  /** A failure is logged and does not stop the other handlers. */
  afterCommit?(message: InboundCandidateMessage): Promise<void>;
};

/**
 * Call once per newly stored message, in the transaction that stores it, then
 * `afterInboundCandidateMessage` once that transaction has committed. What a
 * candidate wrote matters more than what a handler makes of it, so each handler
 * runs in its own savepoint and cannot keep the message from being stored.
 */
export async function onInboundCandidateMessage(
  message: InboundCandidateMessage,
  tx: Tx,
): Promise<void> {
  for (const handler of inboundMessageHandlers) {
    const run = handler.inTransaction;
    if (!run) continue;
    try {
      await tx.transaction((nested) => run.call(handler, nested, message));
    } catch (error) {
      log.error(
        { error, handler: handler.name, messageId: message.messageId },
        "inbound message handler failed; the message is kept",
      );
    }
  }
}

export async function afterInboundCandidateMessage(
  message: InboundCandidateMessage,
): Promise<void> {
  for (const handler of inboundMessageHandlers) {
    try {
      await handler.afterCommit?.(message);
    } catch (error) {
      log.error(
        { error, handler: handler.name, messageId: message.messageId },
        "inbound message handler failed after commit",
      );
    }
  }
}
