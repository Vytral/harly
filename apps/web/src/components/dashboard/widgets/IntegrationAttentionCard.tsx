import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import type { ComponentType } from "react";
import { PlugZap, Send, Video } from "lucide-react";
import { HarlyAILogoMark } from "@/components/ui/icons/HarlyAILogoMark";

import { isDemoMode } from "@harly/config";

import { BrandTile } from "@/components/ui/brand-tile";
import {
  DocuSealLogo,
  GoogleCalendarLogo,
  MicrosoftOutlookLogo,
  SlackLogo,
  ZoomLogo,
} from "@/components/ui/icons/brands";
import { StatusPill } from "@/components/ui/status-pill";
import type { IntegrationHealthKey } from "@/features/integrations/health/model";
import {
  ATTENTION_TARGET,
  reconnectHref,
} from "@/features/integrations/health/attention-view";
import { getIntegrationAttention } from "@/features/integrations/health/repository";
import { can } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { Tile, TileLink } from "./primitives";
import { CardHeader } from "@/components/ui/card";

/** The integration's own mark; Jitsi, Telegram and AI use a plain glyph. */
const MARK: Record<IntegrationHealthKey, ComponentType<{ className?: string }>> = {
  zoom: ZoomLogo,
  gcal: GoogleCalendarLogo,
  outlook: MicrosoftOutlookLogo,
  slack: SlackLogo,
  telegram: Send,
  jitsi: Video,
  docuseal: DocuSealLogo,
  ai: HarlyAILogoMark,
};

/**
 * Quiet notice for integrations that stopped working. Renders nothing when
 * nothing needs attention, in the public demo, or for users who cannot manage
 * integrations.
 */
export async function IntegrationAttentionCard() {
  const t = await getTranslations("shell.integrationAttention");
  if (isDemoMode()) return null;
  if (!(await can("integrations:manage"))) return null;

  const { organization } = await getWorkspaceContext();
  const items = await getIntegrationAttention(organization.id);
  if (items.length === 0) return null;

  return (
    <div className="mt-4">
      <Tile>
        <CardHeader className="pt-5"
          icon={PlugZap}
          title={t("title")}
          count={items.length}
          action={<TileLink href={"/settings/integrations" as Route}>{t("open")}</TileLink>}
        />
        <ul className="flex flex-col gap-0.5 px-2 pb-3 pt-3">
          {items.map((item) => {
            const target = ATTENTION_TARGET[item.integration];
            return (
              <li
                key={item.integration}
                className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5"
              >
                <BrandTile logo={MARK[item.integration]} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {target.name}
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
            );
          })}
        </ul>
      </Tile>
    </div>
  );
}
