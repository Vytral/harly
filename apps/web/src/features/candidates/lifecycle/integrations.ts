import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import {
  domainEventOutbox,
  slackDeliveries,
  webhookDeliveries,
} from "@harly/db";

import {
  byRetention,
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
} from "./contract";

const MERGE = excluded("delivery history; it names the merged record, which redirects");
const EXPORT = excluded("copies sent to the workspace's own systems");
const ACCESS = excluded("derived copies for delivery, of records that are exported");

/** Operational copies: webhooks, Slack, domain events and stored API responses. */
export const integrationsLifecycle: CandidateLifecycle = {
  domain: "integrations",
  tables: {
    webhook_deliveries: { merge: MERGE, anonymize: byRetention, erase: handled, export: EXPORT, accessExport: ACCESS },
    webhook_delivery_attempts: {
      merge: MERGE,
      anonymize: cascade("webhook_delivery_attempts_delivery_id_webhook_deliveries_id_fk"),
      erase: cascade("webhook_delivery_attempts_delivery_id_webhook_deliveries_id_fk"),
      export: EXPORT,
      accessExport: ACCESS,
    },
    slack_deliveries: { merge: MERGE, anonymize: byRetention, erase: handled, export: EXPORT, accessExport: ACCESS },
    domain_event_outbox: { merge: MERGE, anonymize: byRetention, erase: handled, export: EXPORT, accessExport: ACCESS },
    api_idempotency_keys: { merge: MERGE, anonymize: byRetention, erase: handled, export: EXPORT, accessExport: ACCESS },
  },
  // Stored API responses are cleared with the retention copies.
  async erase({ tx, workspaceId, addresses, relatedIds }) {
    const pattern = relatedIds.join("|");
    await tx
      .delete(webhookDeliveries)
      .where(and(eq(webhookDeliveries.workspaceId, workspaceId), sql`${webhookDeliveries.payload}::text ~ ${pattern}`));
    await tx
      .delete(slackDeliveries)
      .where(and(eq(slackDeliveries.workspaceId, workspaceId), sql`${slackDeliveries.payload}::text ~ ${pattern}`));
    await tx.delete(domainEventOutbox).where(
      and(
        eq(domainEventOutbox.workspaceId, workspaceId),
        or(
          inArray(domainEventOutbox.aggregateId, relatedIds),
          sql`${domainEventOutbox.payload}::text ~ ${pattern}`,
          // An inbound webhook names them only by their address.
          ...addresses.map(
            (address) => sql`position(${JSON.stringify(address)} in lower(${domainEventOutbox.payload}::text)) > 0`,
          ),
        ),
      ),
    );
  },
};
