import Link from "next/link";
import type { Route } from "next";
import { PlugZap } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { isDemoMode } from "@harly/config";

import { StatusPill } from "@/components/ui/status-pill";
import {
  reconnectHref,
} from "@/features/integrations/health/attention-view";
import { getIntegrationAttention } from "@/features/integrations/health/repository";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { can } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { Tile, TileHeader, TileLink } from "./primitives";

/**
 * Quiet notice for integrations that stopped working. Renders nothing when
 * nothing needs attention, in the public demo, or for users who cannot manage
 * integrations.
 */
export async function IntegrationAttentionCard() {
  const t = await getTranslations("shell.integrationAttention");
  const tName = await getTranslations("features.integrationsHub.names");
  if (isDemoMode()) return null;
  if (!(await can("integrations:manage"))) return null;

  const { organization } = await getWorkspaceContext();
  const [items, ai] = await Promise.all([
    getIntegrationAttention(organization.id),
    getWorkspaceAiStatus(organization.id),
  ]);
  // AI set up where it worked, on a deployment that cannot reach it.
  const unavailable = ai.enabled && ai.unavailableHere ? ai.unavailableHere : null;
  const shown = unavailable ? items.filter((item) => item.integration !== "ai") : items;
  if (shown.length === 0 && !unavailable) return null;

  return (
    <div className="mt-4">
      <Tile>
        <TileHeader
          icon={PlugZap}
          title={t("title")}
          count={shown.length + (unavailable ? 1 : 0)}
          action={<TileLink href={"/settings/integrations" as Route}>{t("open")}</TileLink>}
        />
        <ul className="flex flex-col gap-0.5 px-2 pb-3 pt-3">
          {unavailable ? (
            <li className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium">
                  {tName("ai")}
                  <StatusPill tone="warning" size="sm">{t("needsAttention")}</StatusPill>
                </p>
                <p className="text-xs text-soft-ink">
                  {t(unavailable === "provider" ? "providerNotOnWorkers" : "endpointNotOnWorkers")}
                </p>
              </div>
              <Link
                href={"/settings/ai" as Route}
                className="shrink-0 rounded-[var(--radius-btn)] border border-mist-border bg-card px-3 py-1.5 text-[13px] font-medium text-near-ink transition-colors hover:bg-card-inset"
              >
                {t("review")}
              </Link>
            </li>
          ) : null}
          {shown.map((item) => (
              <li
                key={item.integration}
                className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {tName(item.integration)}
                    <StatusPill tone={item.reconnectRequired ? "danger" : "warning"} size="sm">
                      {item.reconnectRequired ? t("reconnectRequired") : t("needsAttention")}
                    </StatusPill>
                  </p>
                  <p className="truncate text-xs text-soft-ink">
                    {item.state === "needs_reconnect" ? t("accessRevoked") : t("callsFailing")}
                  </p>
                </div>
                <Link
                  href={reconnectHref(item.integration) as Route}
                  className="shrink-0 rounded-[var(--radius-btn)] border border-mist-border bg-card px-3 py-1.5 text-[13px] font-medium text-near-ink transition-colors hover:bg-card-inset"
                >
                  {t("reconnect")}
                </Link>
              </li>
          ))}
        </ul>
      </Tile>
    </div>
  );
}
