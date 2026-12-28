import "server-only";

import { persistDomainEvent } from "@/server/events/emit";
import { runBehindThread } from "@/server/events/run-of";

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
    // Answering the email of an automation: it must not start that one again.
    const automationParentRunId = await runBehindThread(message.workspaceId, message.threadId, tx);
    await persistDomainEvent(tx, {
      automationParentRunId,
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
