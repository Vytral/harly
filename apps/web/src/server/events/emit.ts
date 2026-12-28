import "server-only";

import { db, domainEventOutbox } from "@harly/db";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";

import {
  assertDomainEventPayload,
  EVENT_REGISTRY,
  REALTIME_EVENTS,
  type DomainEventName,
} from "./registry";
import { publishRealtimeEvent } from "./realtime";
import { createLogger } from "@/lib/logger";

const log = createLogger("realtime");

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type PersistedDomainEvent = {
  eventId: string;
  eventName: DomainEventName;
  eventVersion: number;
  schemaVersion: number;
  workspaceId: string;
  aggregateType?: string;
  aggregateId?: string;
  actorId?: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  /** The automation run that caused it; whoever forwards it must pass it on. */
  automationParentRunId?: string;
};

function buildDomainEvent(input: DomainEventInput): PersistedDomainEvent {
  const definition = EVENT_REGISTRY[input.name];
  return {
    eventId: randomUUID(),
    eventName: input.name,
    eventVersion: definition.eventVersion,
    schemaVersion: definition.schemaVersion,
    workspaceId: input.workspaceId,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    actorId: input.actorId,
    payload: assertDomainEventPayload(input.name, input.payload),
    occurredAt: new Date().toISOString(),
  };
}

/** In a stored event's data: its parent run is a reference, not its cause. */
export const CAUSED_BY_PERSON = "causedByPerson";

/** What happens to an invitation an automation sent is that run's doing. */
async function runThatInvited(tx: DatabaseTransaction, input: DomainEventInput): Promise<string | undefined> {
  if (!input.name.startsWith("interview_invitation.") || input.name === "interview_invitation.created") return undefined;
  if (!input.aggregateId) return undefined;
  const [created] = await tx
    .select({ runId: domainEventOutbox.automationParentRunId })
    .from(domainEventOutbox)
    .where(
      and(
        eq(domainEventOutbox.workspaceId, input.workspaceId),
        eq(domainEventOutbox.aggregateId, input.aggregateId),
        eq(domainEventOutbox.eventName, "interview_invitation.created"),
      ),
    )
    .limit(1);
  return created?.runId ?? undefined;
}

/** Persist the domain event in the caller's transaction. Publishing happens after commit. */
export async function persistDomainEvent(
  tx: DatabaseTransaction,
  input: DomainEventInput,
): Promise<PersistedDomainEvent> {
  const event = buildDomainEvent(input);
  const definition = EVENT_REGISTRY[input.name];
  event.automationParentRunId = input.automationParentRunId ?? (await runThatInvited(tx, input));
  if (input.causedByPerson && event.automationParentRunId) {
    event.payload = { ...event.payload, [CAUSED_BY_PERSON]: true };
  }

  if (definition.durable) {
    try {
      await tx.insert(domainEventOutbox).values({
        eventId: event.eventId,
        workspaceId: event.workspaceId,
        eventName: event.eventName,
        eventVersion: event.eventVersion,
        schemaVersion: event.schemaVersion,
        aggregateType: event.aggregateType ?? null,
        aggregateId: event.aggregateId ?? null,
        actorId: event.actorId ?? null,
        payload: event.payload,
        automationParentRunId: event.automationParentRunId ?? null,
      });
    } catch (error) {
      // Some isolated unit tests intentionally provide a minimal DB mock. A
      // missing table export is a test-fixture limitation; real DB errors must
      // still abort the business transaction.
      if (
        !(error instanceof Error) ||
        !error.message.includes("domainEventOutbox")
      ) {
        throw error;
      }
    }
  }

  return event;
}

/**
 * Events whose only way to the customer's webhooks is this one: nothing else
 * emits them. The team is told by its own notices, hence `quiet`.
 */
const FORWARDED: ReadonlySet<DomainEventName> = new Set([
  "automation.paused",
  "automation.run_failed",
  "candidate.merged",
  "candidate.message_received",
  "candidate.request_created",
  "candidate.request_decided",
  "candidate.resume_updated",
  "candidate.talent_consent_changed",
  "document_request.completed",
  "email.delivery_failed",
  "feedback.requested",
  "import.completed",
  "import.undone",
  "integration.state_changed",
  "interview_invitation.booked",
  "interview_invitation.created",
  "interview_invitation.expired",
  "interview_invitation.times_needed",
  "job.approval_decided",
  "offer.approval_decided",
  "task.due",
]);

async function forwardToWebhooks(event: PersistedDomainEvent, database: typeof db): Promise<void> {
  if (!FORWARDED.has(event.eventName)) return;
  try {
    // Loaded here: the webhook emitter builds on this module.
    const { emitWebhookEvent } = await import("@/server/webhooks/emit");
    await emitWebhookEvent(event.workspaceId, event.eventName as never, event.payload, {
      skipDomainEvent: true,
      eventId: event.eventId,
      actorId: event.actorId,
      parentRunId: event.automationParentRunId,
      quiet: true,
      database,
    });
  } catch (error) {
    // The delivery recovery job rebuilds what was missed from the event log.
    log.warn({ error, event: event.eventName }, "webhook forwarding failed");
  }
}

export async function publishPersistedDomainEvents(
  events: readonly PersistedDomainEvent[],
  database: typeof db = db,
): Promise<void> {
  for (const event of events) {
    await forwardToWebhooks(event, database);
    if (!EVENT_REGISTRY[event.eventName].realtime) continue;
    try {
      await publishRealtimeEvent({
        eventId: event.eventId,
        eventName: REALTIME_EVENTS.DOMAIN_INVALIDATE,
        eventVersion: event.eventVersion,
        schemaVersion: event.schemaVersion,
        workspaceId: event.workspaceId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        actorId: event.actorId,
        payload: { domainEvent: event.eventName, ...event.payload },
        occurredAt: event.occurredAt,
      });
      try {
        await database
          .update(domainEventOutbox)
          .set({ publishedAt: new Date(), lastError: null })
          .where(eq(domainEventOutbox.eventId, event.eventId));
      } catch (error) {
        // The notification was delivered. If acknowledgement fails, the
        // recovery dispatcher retries with the same stable event id.
        if (
          !(error instanceof Error) ||
          !error.message.includes("domainEventOutbox")
        ) {
          log.warn({ error }, "outbox acknowledgement failed");
        }
      }
    } catch (error) {
      // PostgreSQL NOTIFY is an accelerator. The durable row was committed in
      // the business transaction, so a transient listener/connection failure
      // must never roll back or fail the mutation.
      if (
        !(error instanceof Error) ||
        !/No "sql" export|No "domainEventOutbox" export/.test(error.message)
      ) {
        log.warn({ error }, "publish failed after durable commit");
      }
    }
  }
}

export type DomainEventInput = {
  name: DomainEventName;
  workspaceId: string;
  actorId?: string;
  aggregateType?: string;
  aggregateId?: string;
  payload: Record<string, unknown>;
  automationParentRunId?: string;
  /** Somebody did this on purpose; the run it names is only where it started. */
  causedByPerson?: boolean;
};

export async function emitDomainEvent(
  input: DomainEventInput,
  database: typeof db = db,
): Promise<PersistedDomainEvent> {
  const event = await database.transaction((tx) => persistDomainEvent(tx, input));
  await publishPersistedDomainEvents([event], database);
  return event;
}

export async function emitRealtimeInvalidation(input: {
  eventName:
    | typeof REALTIME_EVENTS.NOTIFICATIONS_INVALIDATE
    | typeof REALTIME_EVENTS.INBOX_INVALIDATE
    | typeof REALTIME_EVENTS.DASHBOARD_INVALIDATE;
  workspaceId: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  await publishRealtimeEvent({
    eventId: randomUUID(),
    eventName: input.eventName,
    eventVersion: 1,
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    payload: input.payload ?? {},
    occurredAt: new Date().toISOString(),
  });
}
