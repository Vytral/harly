import "server-only";

import type { Offer, db } from "@harly/db";

import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import {
  emitWebhookEvent,
  webhookOptionsAfterPersist,
} from "@/server/webhooks/emit";

import { serializeOffer } from "./serialize";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type OfferEventName =
  | "offer.created"
  | "offer.sent"
  | "offer.accepted"
  | "offer.declined"
  | "offer.withdrawn"
  | "offer.expired";

/** The offer events of one change, persisted in its transaction. */
export type PersistedOfferEvent = {
  name: OfferEventName;
  event: PersistedDomainEvent;
  payload: Record<string, unknown>;
};

/**
 * The one payload every `offer.*` event and webhook carries: the offer as the
 * REST API shows it, plus the ids of what it belongs to (the same nested ids
 * application events use), so triggers and consumers can filter on them.
 */
export function buildOfferEventPayload(
  offer: Offer,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    offer: serializeOffer(offer),
    application: { id: offer.applicationId },
    candidate: { id: offer.candidateId },
    job: { id: offer.jobId },
    ...extra,
  };
}

/** Persist an offer event in the transaction that changed the offer. */
export async function persistOfferEvent(
  tx: Tx,
  name: OfferEventName,
  offer: Offer,
  options: {
    actorUserId?: string | null;
    automationParentRunId?: string;
    causedByPerson?: boolean;
    extra?: Record<string, unknown>;
  } = {},
): Promise<PersistedOfferEvent> {
  const payload = buildOfferEventPayload(offer, options.extra);
  const event = await persistDomainEvent(tx, {
    name,
    workspaceId: offer.workspaceId,
    actorId: options.actorUserId ?? undefined,
    aggregateType: "offer",
    aggregateId: offer.id,
    automationParentRunId: options.automationParentRunId,
    causedByPerson: options.causedByPerson,
    payload,
  });
  return { name, event, payload };
}

/**
 * Publish persisted offer events after their transaction committed: realtime,
 * then webhooks and automations. A failure here never undoes the change; the
 * outbox row is already durable and the recovery cron delivers the webhook.
 */
export async function publishOfferEvents(
  events: readonly PersistedOfferEvent[],
): Promise<void> {
  await publishPersistedDomainEvents(events.map(({ event }) => event));
  for (const { name, event, payload } of events) {
    await emitWebhookEvent(
      event.workspaceId,
      name,
      { ...payload, eventId: event.eventId },
      webhookOptionsAfterPersist(event),
    );
  }
}
