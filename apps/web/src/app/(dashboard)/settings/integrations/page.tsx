import { FileSpreadsheet, PencilIcon, PlugIcon, WebhookIcon } from "lucide-react";
import type { ComponentType } from "react";
import { getTranslations } from "next-intl/server";

import {
  AshbyLogo,
  CloudflareLogo,
  DocuSealLogo,
  HCaptchaLogo,
  JoinLogo,
  LeverLogo,
  ReCaptchaLogo,
  TheSvgLogo,
  WorkableLogo,
} from "@/components/ui/icons/brands";
import { getIntegrationHub } from "@/features/integrations/hub";
import { IntegrationHub } from "@/features/integrations/ui/IntegrationHub";
import { OAuthFeedback } from "@/components/OAuthFeedback";
import {
  IntegrationMarketplace,
  type MarketplaceGroup,
  type MarketplaceIntegration,
} from "@/features/workspaces/IntegrationMarketplace";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  INTEGRATIONS,
  getIntegrationStatuses,
  getWorkspaceContext,
  isConnected,
  type IntegrationSlug,
} from "@/features/workspaces/integrations-registry";
import { integrationHealthKeyForSlug } from "@/features/integrations/health/registry-mapping";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { SectionHeader } from "@/features/workspaces/settings-ui";
import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type Logo = ComponentType<{ className?: string }>;

function svgBrand(slug: string, alt: string, variant = "default"): Logo {
  return function SvgBrand({ className }: { className?: string }) {
    return (
      <TheSvgLogo
        slug={slug}
        alt={alt}
        variant={variant}
        className={className}
      />
    );
  };
}

const INTEGRATION_LOGOS: Record<IntegrationSlug, Logo> = {
  cal: svgBrand("caldotcom", "Cal.com", "dark"),
  "google-calendar": svgBrand("google-calendar", "Google Calendar"),
  "google-meet": svgBrand("google-meet", "Google Meet"),
  "outlook-calendar": svgBrand("microsoft-outlook", "Microsoft Outlook"),
  "microsoft-teams": svgBrand("microsoft-teams", "Microsoft Teams"),
  zoom: svgBrand("zoom", "Zoom"),
  jitsi: svgBrand("jitsi", "Jitsi"),
  slack: svgBrand("slack", "Slack"),
  outlook: svgBrand("microsoft-outlook", "Microsoft Outlook"),
  discord: svgBrand("discord", "Discord"),
  "teams-notifications": svgBrand("microsoft-teams", "Microsoft Teams"),
  telegram: svgBrand("telegram", "Telegram"),
  gmail: svgBrand("gmail", "Gmail"),
  linkedin: svgBrand("linkedin", "LinkedIn"),
  zapier: svgBrand("zapier", "Zapier"),
  // House feature: a webhook glyph, never another vendor's logo.
  webhooks: WebhookIcon,
  "harly-sign": PencilIcon,
  docuseal: DocuSealLogo,
  turnstile: CloudflareLogo,
  recaptcha: ReCaptchaLogo,
  hcaptcha: HCaptchaLogo,
};

const GreenhouseImportLogo = svgBrand("greenhouse", "Greenhouse");

type Importer = {
  id: string;
  /** Vendor or product name. Omitted when the label is translated. */
  name?: string;
  logo: Logo;
  logoClassName?: string;
  href: string;
};

const IMPORTERS: Importer[] = [
  {
    id: "csv",
    logo: FileSpreadsheet,
    href: "/dashboard/candidates/import?source=csv",
  },
  {
    id: "greenhouse",
    name: "Greenhouse (beta)",
    logo: GreenhouseImportLogo,
    href: "/dashboard/candidates/import?source=greenhouse",
  },
  {
    id: "workable",
    name: "Workable",
    logo: WorkableLogo,
    logoClassName: "size-6",
    href: "/dashboard/candidates/import?source=workable",
  },
  {
    id: "ashby",
    name: "Ashby",
    logo: AshbyLogo,
    logoClassName: "size-6",
    href: "/dashboard/candidates/import?source=ashby",
  },
  {
    id: "lever",
    name: "Lever",
    logo: LeverLogo,
    logoClassName: "size-6",
    href: "/dashboard/candidates/import?source=lever",
  },
  {
    id: "join",
    name: "JOIN.com",
    logo: JoinLogo,
    logoClassName: "size-6",
    href: "/dashboard/candidates/import?source=join",
  },
];

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.integrations");
}

export default async function IntegrationsSettingsPage() {
  const t = await getTranslations("pages.settingsIntegrations.page");
  await requirePagePermission("integrations:manage");
  const { organization } = await getWorkspaceContext();
  const [statuses, hub] = await Promise.all([
    getIntegrationStatuses(organization.id),
    getIntegrationHub(),
  ]);
  const integrationsConfigured = INTEGRATIONS.some(
    (i) => !i.comingSoon && isConnected(i.slug, statuses),
  );

  const marketplaceGroups: MarketplaceGroup[] = CATEGORY_ORDER.map(
    (category) => ({
      anchor: `integrations-${category}`,
      label: CATEGORY_LABELS[category],
      integrations: INTEGRATIONS.filter(
        (i) => i.category === category,
      ).map<MarketplaceIntegration>((i) => {
        const connected = isConnected(i.slug, statuses);
        const healthKey = integrationHealthKeyForSlug(i.slug);
        const health = healthKey ? statuses.health[healthKey] : null;
        return {
          id: i.slug,
          name: i.name,
          description: i.description,
          logo: INTEGRATION_LOGOS[i.slug],
          logoClassName: i.logoClassName,
          tileSurface: i.tileSurface,
          href: i.externalHref ?? `/settings/integrations/${i.slug}`,
          status: i.comingSoon
            ? "coming-soon"
            : health?.reconnectRequired
              ? "reconnect"
              : health?.state === "degraded" || health?.state === "error"
                ? "attention"
                : connected
                  ? "connected"
                  : "available",
        };
      }),
    }),
  ).filter((g) => g.integrations.length > 0);

  const importAction = t("importAction");

  const importerGroups: MarketplaceGroup[] = [
    {
      anchor: "integrations-import",
      label: t("groups.sources"),
      integrations: IMPORTERS.map<MarketplaceIntegration>((i) => ({
        id: i.id,
        name: i.name ?? t("importers.csv.name"),
        description: t(`importers.${i.id}.description`),
        logo: i.logo,
        logoClassName: i.logoClassName,
        href: i.href,
        actionLabel: importAction,
        status: "available",
      })),
    },
  ];

  return (
    <Card id="integrations" className="gap-10 p-6 sm:p-8">
      <OAuthFeedback />

      <div className="border-b border-hairline pb-5">
        <SectionHeader
          icon={PlugIcon}
          title={t("title")}
          badge={
            <StatusPill tone={integrationsConfigured ? "success" : "neutral"}>
              {integrationsConfigured ? t("configured") : t("notConfigured")}
            </StatusPill>
          }
          description={t("description")}
        />
      </div>

      <IntegrationHub entries={hub} />

      <div className="border-t border-hairline pt-8">
        <IntegrationMarketplace groups={marketplaceGroups} />
      </div>

      <section className="space-y-4 border-t border-hairline pt-8">
        <div className="space-y-0.5">
          <h2 className="text-heading font-semibold text-near-ink">
            {t("migration.title")}
          </h2>
          <p className="text-small text-soft-ink">
            {t("migration.description")}
          </p>
        </div>

        <IntegrationMarketplace groups={importerGroups} />
      </section>
    </Card>
  );
}
