/**
 * Presentation facts for integrations that need the user's attention. Pure, so
 * the dashboard card and its tests share one mapping from health key to the
 * integration's name and its settings page.
 */

import { INTEGRATION_CATALOG } from "@/features/integrations/catalog";

import type { IntegrationHealthKey } from "./model";

export const ATTENTION_TARGET = Object.fromEntries(
  INTEGRATION_CATALOG.map((entry) => [
    entry.key,
    { name: entry.name, slug: entry.slugs[0] ?? entry.key, href: entry.configureHref },
  ]),
) as Readonly<Record<IntegrationHealthKey, { name: string; slug: string; href: string }>>;

export function reconnectHref(integration: IntegrationHealthKey): string {
  return ATTENTION_TARGET[integration].href;
}

export function attentionMessage(
  item: { state: "degraded" | "needs_reconnect" | "error" },
  t: (key: string) => string,
): string {
  if (item.state === "needs_reconnect") return t("shell.integrationAttention.accessRevoked");
  return t("shell.integrationAttention.callsFailing");
}
