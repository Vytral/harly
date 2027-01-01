import "server-only";

import { and, asc, eq, gte, inArray, lte, notExists, sql } from "drizzle-orm";

import {
  db,
  domainEventOutbox,
  webhookDeliveries,
  webhookEndpoints,
} from "@harly/db";

import { createLogger } from "@/lib/logger";

import { buildWebhookEnvelope, WEBHOOK_EVENTS, type WebhookEvent } from "./events";
import { endpointWants, jobOfEvent } from "./filters";

const log = createLogger("webhooks");

/**
 * Webhook durability. `emitWebhookEvent` inserts the delivery rows after the
 * business transaction committed, so a crash in between would lose the webhook
 * even though the event is safe in the domain event log. This job rebuilds the
 * missing deliveries from that log: an event with an enabled, subscribed
 * endpoint and no delivery for it gets one, with the same envelope the fast
 * path would have built. An event that already has its delivery (found by the
 * event id in the envelope) is left alone, so running it again changes nothing.
 *
 * It only looks at events older than `graceMs` (the fast path has had its
 * chance) and newer than `windowMs`, and only at endpoints that existed when
 * the event happened, so enabling or adding an endpoint never replays history.
 */
export const WEBHOOK_RECOVERY_GRACE_MS = 2 * 60_000;
export const WEBHOOK_RECOVERY_WINDOW_MS = 2 * 60 * 60_000;

export async function recoverWebhookDeliveries(
  input: {
    database?: typeof db;
    now?: Date;
    graceMs?: number;
    windowMs?: number;
    batchSize?: number;
  } = {},
): Promise<{ created: number }> {
  const database = input.database ?? db;
  const now = input.now ?? new Date();
  const newest = new Date(now.getTime() - (input.graceMs ?? WEBHOOK_RECOVERY_GRACE_MS));
  const oldest = new Date(now.getTime() - (input.windowMs ?? WEBHOOK_RECOVERY_WINDOW_MS));

  const batchSize = input.batchSize ?? 200;
  const missingAfter = (skipped: number) => database
    .select({
      eventId: domainEventOutbox.eventId,
      workspaceId: domainEventOutbox.workspaceId,
      eventName: domainEventOutbox.eventName,
      eventVersion: domainEventOutbox.eventVersion,
      schemaVersion: domainEventOutbox.schemaVersion,
      aggregateType: domainEventOutbox.aggregateType,
      aggregateId: domainEventOutbox.aggregateId,
      payload: domainEventOutbox.payload,
      parentRunId: domainEventOutbox.automationParentRunId,
      occurredAt: domainEventOutbox.createdAt,
      endpointId: webhookEndpoints.id,
      events: webhookEndpoints.events,
      filters: webhookEndpoints.filters,
    })
    .from(domainEventOutbox)
    .innerJoin(
      webhookEndpoints,
      and(
        eq(webhookEndpoints.workspaceId, domainEventOutbox.workspaceId),
        eq(webhookEndpoints.enabled, true),
        lte(webhookEndpoints.createdAt, domainEventOutbox.createdAt),
        sql`${webhookEndpoints.events} @> to_jsonb(${domainEventOutbox.eventName})`,
      ),
    )
    .where(
      and(
        inArray(domainEventOutbox.eventName, [...WEBHOOK_EVENTS]),
        gte(domainEventOutbox.createdAt, oldest),
        lte(domainEventOutbox.createdAt, newest),
        notExists(
          database
            .select({ id: webhookDeliveries.id })
            .from(webhookDeliveries)
            .where(
              and(
                eq(webhookDeliveries.endpointId, webhookEndpoints.id),
                sql`${webhookDeliveries.payload}->>'eventId' = ${domainEventOutbox.eventId}::text`,
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(domainEventOutbox.createdAt), asc(domainEventOutbox.id), asc(webhookEndpoints.id))
    .limit(batchSize)
    .offset(skipped);

  let created = 0;
  // Events an endpoint filters out stay "missing", so page past them or they
  // would fill every batch.
  let skipped = 0;
  while (created < batchSize && skipped < 25 * batchSize) {
  const missing = await missingAfter(skipped);
  for (const row of missing) {
    // One event that cannot be rebuilt must not stop the ones behind it.
    try {
    const data = {
      ...(row.payload as Record<string, unknown>),
      eventId: row.eventId,
    };
    const job = jobOfEvent(database, row.workspaceId, row.eventName, data);
    if (!(await endpointWants(row, row.eventName, job))) {
      skipped += 1;
      continue;
    }
    const envelope = buildWebhookEnvelope({
      event: row.eventName as WebhookEvent,
      workspaceId: row.workspaceId,
      data,
      eventId: row.eventId,
      eventVersion: row.eventVersion,
      schemaVersion: row.schemaVersion,
      occurredAt: row.occurredAt.toISOString(),
      parentRunId: row.parentRunId ?? undefined,
      aggregateType: row.aggregateType ?? undefined,
      aggregateId: row.aggregateId ?? undefined,
    });
    // Check again under a lock on this (endpoint, event): an overlapping run
    // or the fast path must not add a second delivery.
    const inserted = await database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`webhook-recovery:${row.endpointId}:${row.eventId}`}, 0))`,
      );
      const [existing] = await tx
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.endpointId, row.endpointId),
            sql`${webhookDeliveries.payload}->>'eventId' = ${row.eventId}`,
          ),
        )
        .limit(1);
      if (existing) return false;
      await tx.insert(webhookDeliveries).values({
        workspaceId: row.workspaceId,
        endpointId: row.endpointId,
        event: row.eventName,
        payload: envelope,
        status: "pending",
      });
      return true;
    });
    if (inserted) created += 1;
    } catch (error) {
      skipped += 1;
      log.error(error, "[webhooks] a delivery could not be rebuilt", { eventId: row.eventId });
    }
  }
  if (missing.length < batchSize) break;
  }
  return { created };
}
