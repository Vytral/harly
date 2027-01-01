/**
 * Owner, tag and note events. Persist in the transaction that made the change,
 * publish after it commits. Payloads are ids only.
 */
import "server-only";

import type { db } from "@harly/db";

import { createLogger } from "@/lib/logger";

import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "./emit";

const log = createLogger("record-events");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Change = {
  workspaceId: string;
  actorId: string | null;
  /** The workflow run whose step made the change. */
  automationParentRunId?: string;
};

export function persistTagEvent(
  tx: Tx,
  name: "candidate.tag_added" | "candidate.tag_removed",
  change: Change & { candidateId: string; tagId: string },
): Promise<PersistedDomainEvent> {
  return persistDomainEvent(tx, {
    name,
    workspaceId: change.workspaceId,
    actorId: change.actorId ?? undefined,
    aggregateType: "candidate",
    aggregateId: change.candidateId,
    automationParentRunId: change.automationParentRunId,
    payload: { candidate: { id: change.candidateId }, tagId: change.tagId },
  });
}

export function persistNoteAddedEvent(
  tx: Tx,
  change: Change & { candidateId: string; noteId: string; mentionedUserIds: string[] },
): Promise<PersistedDomainEvent> {
  return persistDomainEvent(tx, {
    name: "candidate.note_added",
    workspaceId: change.workspaceId,
    actorId: change.actorId ?? undefined,
    aggregateType: "candidate",
    aggregateId: change.candidateId,
    automationParentRunId: change.automationParentRunId,
    payload: {
      candidate: { id: change.candidateId },
      noteId: change.noteId,
      mentionedUserIds: change.mentionedUserIds,
    },
  });
}

export function persistOwnerChangedEvent(
  tx: Tx,
  change: Change & { applicationId: string; fromOwnerId: string | null; toOwnerId: string | null },
): Promise<PersistedDomainEvent> {
  return persistDomainEvent(tx, {
    name: "application.owner_changed",
    workspaceId: change.workspaceId,
    actorId: change.actorId ?? undefined,
    aggregateType: "application",
    aggregateId: change.applicationId,
    automationParentRunId: change.automationParentRunId,
    payload: {
      application: { id: change.applicationId },
      fromOwnerId: change.fromOwnerId,
      toOwnerId: change.toOwnerId,
    },
  });
}

/**
 * Realtime, webhooks (when the event is offered to them) and automations. Never
 * throws: the change is stored, and the outbox delivers what is missed here.
 */
export async function publishRecordEvents(
  events: readonly PersistedDomainEvent[],
  options: { database?: typeof db; automationParentRunId?: string; quiet?: boolean } = {},
): Promise<void> {
  if (events.length === 0) return;
  try {
    await publishPersistedDomainEvents(events, options.database);
    const { isWebhookEvent } = await import("@/server/webhooks/events");
    const { emitWebhookEvent } = await import("@/server/webhooks/emit");
    for (const event of events) {
      // The others reach automations through the outbox, within seconds.
      if (!isWebhookEvent(event.eventName)) continue;
      await emitWebhookEvent(
        event.workspaceId,
        event.eventName,
        { ...event.payload, eventId: event.eventId },
        {
          skipDomainEvent: true,
          eventId: event.eventId,
          actorId: event.actorId,
          parentRunId: options.automationParentRunId,
          database: options.database,
          quiet: options.quiet,
        },
      );
    }
  } catch (error) {
    log.error({ error }, "record event delivery failed after commit");
  }
}
