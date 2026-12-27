import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import {
  apiIdempotencyKeys,
  domainEventOutbox,
  slackDeliveries,
  webhookDeliveries,
} from "@harly/db";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type PayloadSource,
  type RemovalContext,
} from "./contract";
import { keep } from "./values";

const WEBHOOKS: PayloadSource = {
  name: "webhookDeliveries",
  table: webhookDeliveries,
  columns: [webhookDeliveries.payload],
};
const API_RESPONSES: PayloadSource = {
  name: "apiIdempotencyKeys",
  table: apiIdempotencyKeys,
  columns: [apiIdempotencyKeys.responseBody],
};

const MERGE = excluded("delivery history; it names the merged record, which redirects");
const EXPORT = excluded("copies sent to the workspace's own systems");

/** Slack messages and domain events that mention one of `ids`. */
async function deleteEvents({ tx, workspaceId }: RemovalContext, ids: string[]) {
  const pattern = ids.join("|");
  await tx
    .delete(slackDeliveries)
    .where(
      and(
        eq(slackDeliveries.workspaceId, workspaceId),
        sql`${slackDeliveries.payload}::text ~ ${pattern}`,
      ),
    );
  await tx
    .delete(domainEventOutbox)
    .where(
      and(
        eq(domainEventOutbox.workspaceId, workspaceId),
        or(
          inArray(domainEventOutbox.aggregateId, ids),
          sql`${domainEventOutbox.payload}::text ~ ${pattern}`,
        ),
      ),
    );
}

async function clearResponses({ tx, mentions }: RemovalContext) {
  await tx
    .update(apiIdempotencyKeys)
    .set({ responseBody: null, updatedAt: keep(apiIdempotencyKeys.updatedAt) })
    .where(mentions(API_RESPONSES));
}

/** Operational copies: webhooks, Slack, domain events and stored API responses. */
export const integrationsLifecycle: CandidateLifecycle = {
  domain: "integrations",
  tables: {
    webhook_deliveries: { merge: MERGE, anonymize: handled, erase: handled, export: EXPORT },
    webhook_delivery_attempts: {
      merge: MERGE,
      anonymize: cascade("webhook_delivery_attempts_delivery_id_webhook_deliveries_id_fk"),
      erase: cascade("webhook_delivery_attempts_delivery_id_webhook_deliveries_id_fk"),
      export: EXPORT,
    },
    slack_deliveries: { merge: MERGE, anonymize: handled, erase: handled, export: EXPORT },
    domain_event_outbox: { merge: MERGE, anonymize: handled, erase: handled, export: EXPORT },
    api_idempotency_keys: { merge: MERGE, anonymize: handled, erase: handled, export: EXPORT },
  },
  payloads: [WEBHOOKS, API_RESPONSES],
  async anonymize(context) {
    await context.tx.delete(webhookDeliveries).where(context.mentions(WEBHOOKS));
    await deleteEvents(context, context.relatedIds);
  },
  anonymizeExtended: clearResponses,
  async erase(context) {
    const ids = [context.candidateId, ...context.applicationIds];
    await context.tx.delete(webhookDeliveries).where(context.mentions(WEBHOOKS));
    await deleteEvents(context, ids);
    await clearResponses(context);
  },
};
