import Link from "next/link";
import type { Route } from "next";
import type { ComponentType } from "react";
import { getTranslations } from "next-intl/server";

import {
  AlertTriangle,
  ArrowUpRightIcon,
  CheckIcon,
  PlusIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { BrandTile } from "@/components/ui/brand-tile";
import { Card } from "@/components/ui/card";

type Logo = ComponentType<{ className?: string }>;

export type MarketplaceIntegration = {
  id: string;
  name: string;
  description: string;
  logo: Logo;
  logoClassName?: string;
  tileSurface?: "light" | "dark";
  href?: string;
  /**
   * `attention` = connected but degraded or erroring; `reconnect` = the stored
   * credential is dead and the user must reconnect.
   */
  status: "available" | "connected" | "attention" | "reconnect" | "coming-soon";
  actionLabel?: string;
};

type MarketplaceLabels = {
  comingSoon: string;
  /** Short state text shown on a marketplace row, next to the name. */
  rowState: Partial<Record<MarketplaceIntegration["status"], string>>;
  openIntegration: (name: string) => string;
};

export type MarketplaceGroup = {
  label: string;
  integrations: MarketplaceIntegration[];
};

/** Trailing affordance for a row. Purely visual — the whole row is the link. */
function RowIndicator({
  integration,
  comingSoonLabel,
}: {
  integration: MarketplaceIntegration;
  comingSoonLabel: string;
}) {
  if (integration.status === "coming-soon") {
    return (
      <span className="shrink-0 rounded-md border border-dashed px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
        {comingSoonLabel}
      </span>
    );
  }

  const connected = integration.status === "connected";
  const issue =
    integration.status === "attention" || integration.status === "reconnect";

  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors group-hover:bg-accent group-hover:text-foreground",
        connected && "text-near-ink group-hover:text-near-ink",
        issue && "text-warning-clay group-hover:text-warning-clay",
      )}
    >
      {connected ? (
        <CheckIcon className="size-4" />
      ) : issue ? (
        <AlertTriangle className="size-4" aria-hidden="true" />
      ) : integration.actionLabel === "Import" ? (
        <ArrowUpRightIcon className="size-4" />
      ) : (
        <PlusIcon className="size-4" />
      )}
    </span>
  );
}

function IntegrationRow({
  integration,
  labels,
}: {
  integration: MarketplaceIntegration;
  labels: MarketplaceLabels;
}) {
  const Logo = integration.logo;
  const connected = integration.status === "connected";
  const interactive =
    integration.status !== "coming-soon" && Boolean(integration.href);
  const stateLabel = labels.rowState[integration.status];

  const inner = (
    <>
      <BrandTile logo={Logo} logoClassName={integration.logoClassName} surface={integration.tileSurface} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {integration.name}
          </span>
          {stateLabel ? (
            <span
              className={cn(
                "shrink-0 text-[11px] font-medium",
                connected ? "text-near-ink" : "text-warning-clay",
              )}
            >
              {stateLabel}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {integration.description}
        </span>
      </span>
      <RowIndicator
        integration={integration}
        comingSoonLabel={labels.comingSoon}
      />
    </>
  );

  const base =
    "group flex min-w-0 items-center gap-3 border-t border-hairline px-5 py-3 transition-colors";

  if (interactive) {
    return (
      <Link
        href={integration.href as Route}
        aria-label={labels.openIntegration(integration.name)}
        className={cn(
          base,
          "hover:bg-card-inset/60 focus-visible:bg-card-inset/60 focus-visible:outline-none",
        )}
      >
        {inner}
      </Link>
    );
  }

  return <div className={base}>{inner}</div>;
}

export async function IntegrationMarketplace({
  groups,
}: {
  groups: MarketplaceGroup[];
}) {
  const t = await getTranslations("features.workspaces.integrationMarketplace");
  const labels: MarketplaceLabels = {
    comingSoon: t("comingSoon"),
    rowState: {
      connected: t("connected"),
      attention: t("attention"),
      reconnect: t("reconnect"),
    },
    openIntegration: (name) => t("openIntegration", { name }),
  };

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.label} aria-labelledby={`integration-${group.label}`}>
          <Card className="gap-0 overflow-hidden p-0">
          <h3
            id={`integration-${group.label}`}
            className="px-5 pt-4 pb-2 text-title font-semibold text-near-ink"
          >
            {group.label}
          </h3>
          <div className="grid sm:grid-cols-2 sm:[&>*:nth-child(odd)]:border-r sm:[&>*]:border-hairline">
            {group.integrations.map((integration) => (
              <IntegrationRow
                key={integration.id}
                integration={integration}
                labels={labels}
              />
            ))}
          </div>
          </Card>
        </section>
      ))}
    </div>
  );
}
