import "server-only";

import { persistDomainEvent } from "@/server/events/emit";

import type { InboundMessageHandler } from "./inbound";

/** A first mailbox sync imports history, which is not news. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** `candidate.message_received`, whichever way the message arrived. Ids only. */
export const messageReceivedEvent: InboundMessageHandler = {
  name: "message-received-event",
  async inTransaction(tx, message) {
    if (message.receivedAt && Date.now() - message.receivedAt.getTime() > RECENT_MS) return;
    // An out-of-office or a bounce is not them writing, and answering one would loop.
    if (message.automatic) return;
    await persistDomainEvent(tx, {
      name: "candidate.message_received",
      workspaceId: message.workspaceId,
      aggregateType: "candidate",
      aggregateId: message.candidateId,
      payload: {
        candidate: { id: message.candidateId },
        ...(message.applicationId ? { application: { id: message.applicationId } } : {}),
        threadId: message.threadId,
        messageId: message.messageId,
      },
    });
  },
};
