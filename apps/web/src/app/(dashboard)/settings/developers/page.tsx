import { API_SCOPES, PUBLISHABLE_SCOPES } from "@harly/api";

import { DevelopersSettings } from "@/features/developers/DevelopersSettings";
import {
  getLastWebhookDelivery,
  listApiKeys,
  listWebhookDeliveries,
  listWebhookEndpoints,
  serializeApiKey,
  serializeWebhookEndpoint,
} from "@/features/developers/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  getRolePermissions,
  requirePagePermission,
} from "@/features/workspaces/permissions-server";
import {
  WEBHOOK_EVENTS,
  webhookEventLabelKey,
} from "@/server/webhooks/events";
import { summarizeDeliveries } from "@/features/developers/webhook-ui";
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
  const { organization, roleKey } = await getWorkspaceContext();
  const permissions = await getRolePermissions(organization.id, roleKey);
  const canManage = permissions.includes("integrations:manage");

  const [keys, endpoints] = await Promise.all([
    listApiKeys(organization.id),
    listWebhookEndpoints(organization.id),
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
      };
    }),
  );

  const appUrl = getHarlyPublicOrigin();

  return (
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
      }))}
    />
  );
}
