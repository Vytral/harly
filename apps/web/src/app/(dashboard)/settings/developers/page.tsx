import { API_SCOPES, PUBLISHABLE_SCOPES } from "@harly/api";

import { listSecrets } from "@/features/automations/secrets/data";
import { SecretsSection } from "@/features/automations/secrets/SecretsSection";
import { DevelopersSettings } from "@/features/developers/DevelopersSettings";
import {
  getLastWebhookDelivery,
  listApiKeys,
  listWebhookDeliveries,
  listWebhookEndpoints,
  serializeApiKey,
  serializeWebhookEndpoint,
} from "@/features/developers/data";
import { countWaitingDeliveries } from "@/features/developers/delivery-log";
import { listWebhookFilterChoices } from "@/features/developers/filter-choices";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  getRolePermissions,
  requirePagePermission,
} from "@/features/workspaces/permissions-server";
import {
  WEBHOOK_EVENTS,
  webhookEventLabelKey,
} from "@/server/webhooks/events";
import { sampleEnvelope } from "@/server/webhooks/catalog";
import { summarizeDeliveries } from "@/features/developers/webhook-ui";
import { isEncryptionConfigured } from "@/lib/crypto";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.developers");
}

export default async function DevelopersSettingsPage() {
  const tWebhookEvents = await getTranslations("labels.webhooks.events");
  await requirePagePermission("integrations:manage");
  const { organization, roleKey, user } = await getWorkspaceContext();
  const permissions = await getRolePermissions(organization.id, roleKey);
  const canManage = permissions.includes("integrations:manage");

  const [keys, endpoints, secrets, filterChoices] = await Promise.all([
    listApiKeys(organization.id),
    listWebhookEndpoints(organization.id),
    listSecrets({ workspaceId: organization.id, actorId: user.id }),
    listWebhookFilterChoices(),
  ]);

  const webhooks = await Promise.all(
    endpoints.map(async (endpoint) => {
      const recent = await listWebhookDeliveries({
        workspaceId: organization.id,
        endpointId: endpoint.id,
        limit: 20,
      });
      return {
        ...serializeWebhookEndpoint(endpoint),
        lastDelivery: await getLastWebhookDelivery({
          workspaceId: organization.id,
          endpointId: endpoint.id,
        }),
        recent: summarizeDeliveries(recent),
        waiting: endpoint.pausedAt
          ? await countWaitingDeliveries(organization.id, endpoint.id)
          : 0,
      };
    }),
  );

  const appUrl = getHarlyPublicOrigin();

  return (
    <div className="space-y-6">
      <DevelopersSettings
        canManage={canManage}
        appUrl={appUrl}
        apiKeys={keys.map(serializeApiKey)}
        webhooks={webhooks}
        scopes={[...API_SCOPES]}
        publishableScopes={[...PUBLISHABLE_SCOPES]}
        webhookEvents={WEBHOOK_EVENTS.map((event) => ({
          value: event,
          label: tWebhookEvents(webhookEventLabelKey(event)),
          sample: JSON.stringify(sampleEnvelope(event), null, 2),
        }))}
        webhookFilterChoices={filterChoices}
      />
      <SecretsSection secrets={secrets} encryptionAvailable={isEncryptionConfigured()} />
    </div>
  );
}
