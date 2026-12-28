import "server-only";

import type { db } from "@harly/db";

import { publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import { isWebhookEvent } from "@/server/webhooks/events";

/**
 * Sends the invitation events of a committed change to the customer's webhooks
 * and starts the automations waiting for them. Their payload is ids and times:
 * no name, note or link. Withdrawals stay internal, as their reason can name a
 * rejection. The team was told by its own notices.
 */
export async function forwardInvitationEvents(
  events: readonly PersistedDomainEvent[],
  database?: typeof db,
): Promise<void> {
  for (const event of events) {
    if (!event.eventName.startsWith("interview_invitation.") || !isWebhookEvent(event.eventName)) continue;
    await emitWebhookEvent(event.workspaceId, event.eventName, event.payload, {
      skipDomainEvent: true,
      eventId: event.eventId,
      actorId: event.actorId,
      quiet: true,
      database,
    });
  }
}

export async function publishInvitationEvents(events: readonly PersistedDomainEvent[]): Promise<void> {
  await publishPersistedDomainEvents(events);
  await forwardInvitationEvents(events);
}
