import "server-only";

import { and, eq } from "drizzle-orm";

import { db, webhookEndpoints, webhookDeliveries } from "@harly/db";

import { dispatchDueWebhooks } from "./dispatch";
import { endpointWants, jobOfEvent } from "./filters";
import { buildWebhookEnvelope, type WebhookEvent } from "./events";
import { notifySlackEvent } from "@/server/notify/slack";
import { notifyChatEvent, notifyTelegramEvent } from "@/server/notify/dispatch";
import { notifyInboxEvent } from "@/server/notify/inbox";
import { notifyOutlookEvent } from "@/server/notify/outlook";
import { notifyZoomEvent } from "@/server/notify/zoom";
import { dispatchWorkflowEvent } from "@/features/automations/dispatch";
import { createLogger } from "@/lib/logger";
import { deriveEventAggregate } from "@/server/events/aggregate";
import { emitDomainEvent } from "@/server/events/emit";
import { keepAlive } from "@harly/db/background";

const log = createLogger("webhooks");

type EmitWebhookOptions = {
  actorId?: string;
  eventId?: string;
  /** The durable event was inserted in the business transaction already. */
  skipDomainEvent?: boolean;
  /** Workflow run that caused this event; used for deterministic loop control. */
  parentRunId?: string;
  /** Explicit database boundary for workflow workers and isolated tests. */
  database?: typeof db;
  /**
   * Skip the notices to people (chat apps and the inbox): a bulk run sends one
   * of its own. Webhooks and automations still receive the event.
   */
  quiet?: boolean;
};

/** Options for `emitWebhookEvent` after `persistDomainEvent` already ran. */
export function webhookOptionsAfterPersist(
  persisted: { eventId: string; actorId?: string; automationParentRunId?: string },
  extra?: { actorId?: string; parentRunId?: string },
): EmitWebhookOptions {
  return {
    skipDomainEvent: true,
    eventId: persisted.eventId,
    actorId: extra?.actorId ?? persisted.actorId,
    parentRunId: extra?.parentRunId ?? persisted.automationParentRunId,
  };
}

/**
 * Emit a domain event to all subscribed webhook endpoints.
 *
 * Durability contract: the delivery rows are inserted synchronously (awaited),
 * so even if the immediate best-effort send is interrupted, the cron dispatcher
 * will retry. Failures here never propagate to the caller , a broken webhook
 * must not break the hiring flow that triggered it.
 */
export async function emitWebhookEvent(
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
  options: EmitWebhookOptions = {},
): Promise<void> {
  const database = options.database ?? db;
  let persistedEventId =
    options.eventId ??
    (typeof data.eventId === "string" && data.eventId.length > 0
      ? data.eventId
      : undefined);
  if (!options.skipDomainEvent) {
    const aggregate = deriveEventAggregate(event, data);
    const persistedEvent = await emitDomainEvent({
      name: event,
      workspaceId,
      actorId: options.actorId,
      aggregateType: aggregate?.type,
      aggregateId: aggregate?.id,
      payload: data,
      automationParentRunId: options.parentRunId,
    }, database).catch((error) =>
      log.error({ workspaceId, event, error }, "domain event emit failed"),
    );
    persistedEventId ??= persistedEvent?.eventId;
  }

  try {
    const endpoints = await database
      .select()
      .from(webhookEndpoints)
      .where(
        and(
          eq(webhookEndpoints.workspaceId, workspaceId),
          eq(webhookEndpoints.enabled, true),
        ),
      );

    const job = jobOfEvent(database, workspaceId, event, data);
    const subscribed: typeof endpoints = [];
    for (const endpoint of endpoints) {
      if (await endpointWants(endpoint, event, job)) subscribed.push(endpoint);
    }
    if (subscribed.length > 0) {
      const aggregate = deriveEventAggregate(event, data);

      for (const endpoint of subscribed) {
        const payload = buildWebhookEnvelope({
          event,
          workspaceId,
          data,
          eventId: persistedEventId,
          eventVersion: 1,
          schemaVersion: 1,
          parentRunId: options.parentRunId,
          aggregateType: aggregate?.type,
          aggregateId: aggregate?.id,
        });
        const [row] = await database
          .insert(webhookDeliveries)
          .values({
            workspaceId,
            endpointId: endpoint.id,
            event,
            payload,
            status: "pending",
          })
          .returning();

        if (!row) continue;
        // A paused endpoint keeps it queued.
        if (endpoint.pausedAt) continue;
        // Best-effort immediate delivery; the dispatcher is the safety net.
        keepAlive(dispatchDueWebhooks(1, [row.id]).catch((err) =>
          log.error(err, "deliverWebhook failed"),
        ), "dispatchDueWebhooks");
      }
    }
  } catch (error) {
    log.error({ workspaceId, event, error }, "[webhooks] emit failed");
  }

  if (!options.quiet) {
    // Chat webhooks remain best-effort. OAuth Slack is durably queued before the
    // event returns, and its dispatcher owns retries/dead-lettering.
    keepAlive(notifyChatEvent(workspaceId, event, data).catch((err) =>
      log.error(err, "notifyChatEvent failed"),
    ), "notifyChatEvent");
    keepAlive(notifyTelegramEvent(workspaceId, event, data).catch((err) =>
      log.error(err, "notifyTelegramEvent failed"),
    ), "notifyTelegramEvent");
    await notifySlackEvent(workspaceId, event, data).catch((err) =>
      log.error(err, "notifySlackEvent failed"),
    );
    keepAlive(notifyInboxEvent(
      workspaceId,
      event,
      data,
      options.actorId ??
        (typeof data.actorId === "string" ? data.actorId : undefined),
      options.eventId ??
        (typeof data.eventId === "string" ? data.eventId : undefined),
    ).catch((err) => log.error(err, "notifyInboxEvent failed")), "notifyInboxEvent");
    keepAlive(notifyOutlookEvent(workspaceId, event, data).catch((err) =>
      log.error(err, "notifyOutlookEvent failed"),
    ), "notifyOutlookEvent");
    keepAlive(notifyZoomEvent(workspaceId, event, data).catch((err) =>
      log.error(err, "notifyZoomEvent failed"),
    ), "notifyZoomEvent");
  }

  // Fire-and-forget: workflow automations. Finds enabled workflows whose
  // trigger matches this event and kicks off a best-effort run per match
  // (decision D3 — same pattern as the chat notify above). The run row is
  // persisted before execution, so a crash leaves it reclaimable by the cron.
  keepAlive(dispatchWorkflowEvent(workspaceId, event, data, {
    sourceEventId:
      persistedEventId ??
      (typeof data.eventId === "string" ? data.eventId : undefined),
    parentRunId: options.parentRunId,
    database,
  }).catch((err) =>
    log.error(err, "dispatchWorkflowEvent failed"),
  ), "dispatchWorkflowEvent");
}
