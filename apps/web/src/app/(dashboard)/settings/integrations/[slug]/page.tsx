import { notFound, redirect } from "next/navigation";
import type { Metadata, Route } from "next";
import { pageTitle } from "@/lib/page-title";
import type { ComponentType, ReactNode } from "react";
import { getTranslations } from "next-intl/server";

import { TheSvgLogo } from "@/components/ui/icons/brands";
import {
  CloudflareLogo,
  DocuSealLogo,
  HCaptchaLogo,
  ReCaptchaLogo,
} from "@/components/ui/icons/brands";
import { BadgeCheckIcon } from "lucide-react";
import { DemoLockedNotice } from "@/features/demo/DemoLockedNotice";
import type { IntegrationHealthView } from "@/features/integrations/health/model";
import { integrationHealthKeyForSlug } from "@/features/integrations/health/registry-mapping";
import { INTEGRATION_CATALOG } from "@/features/integrations/catalog";
import { getIntegrationHub } from "@/features/integrations/hub";
import { IntegrationRow } from "@/features/integrations/ui/IntegrationRow";
import { StatusRowProvider } from "@/features/integrations/ui/StatusRowSlot";
import { CalConnectPanel } from "@/features/workspaces/CalConnectPanel";
import { ChatWebhookPanel } from "@/features/workspaces/ChatWebhookPanel";
import { EsignConnectPanel } from "@/features/workspaces/EsignConnectPanel";
import { HarlySignConnectPanel } from "@/features/workspaces/HarlySignConnectPanel";
import { GCalConnectPanel } from "@/features/workspaces/GCalConnectPanel";
import { GoogleMeetConnectPanel } from "@/features/workspaces/GoogleMeetConnectPanel";
import { JitsiConnectPanel } from "@/features/workspaces/JitsiConnectPanel";
import { MicrosoftTeamsConnectPanel } from "@/features/workspaces/MicrosoftTeamsConnectPanel";
import { OutlookConnectPanel } from "@/features/workspaces/OutlookConnectPanel";
import { SlackConnectPanel } from "@/features/workspaces/SlackConnectPanel";
import { TelegramConnectPanel } from "@/features/workspaces/TelegramConnectPanel";
import { CaptchaConnectPanel } from "@/features/workspaces/CaptchaConnectPanel";
import { ZoomConnectPanel } from "@/features/workspaces/ZoomConnectPanel";
import {
  getIntegration,
  getIntegrationStatuses,
  getWorkspaceContext,
  type IntegrationDefinition,
  type IntegrationSlug,
} from "@/features/workspaces/integrations-registry";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceCalStatus } from "@/lib/cal/config";
import { getWorkspaceEsignStatus } from "@/lib/esign/config";
import { memberCalendarsChoice, outlookIsWriter } from "@/lib/calendar/writer";
import { getWorkspaceGCalStatus } from "@/lib/gcal/config";
import { outlookAccountKind } from "@/lib/outlook/account";
import { getWorkspaceJitsiStatus } from "@/lib/jitsi/config";
import { getWorkspaceChatStatus } from "@/lib/notify/config";
import { getWorkspaceOutlookStatus } from "@/lib/outlook/config";
import { getWorkspaceSlackStatus } from "@/lib/slack/config";
import { teamsSupported } from "@/lib/notify/teams-url";
import { getWorkspaceTelegramStatus } from "@/lib/telegram/config";
import { getWorkspaceCaptchaStatus } from "@/lib/captcha";
import { getZoomConfig } from "@/lib/zoom/config";
import {
  getEsignWebhookBaseUrl,
  getHarlyPublicOrigin,
} from "@/lib/public-origin";
import { buildEsignWebhookUrl } from "@/lib/esign/webhook-url";
import { isDemoMode } from "@harly/config";
import {
  WEBHOOK_EVENTS,
  webhookEventLabelKey,
} from "@/server/webhooks/events";
import { BrandTile } from "@/components/ui/brand-tile";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

type Logo = ComponentType<{ className?: string }>;

function svgBrand(slug: string, alt: string, variant = "default"): Logo {
  return function SvgBrand({ className }: { className?: string }) {
    return (
      <TheSvgLogo slug={slug} alt={alt} variant={variant} className={className} />
    );
  };
}

const DETAIL_LOGOS: Record<IntegrationSlug, Logo> = {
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
  webhooks: svgBrand("zapier", "Webhooks"),
  "harly-sign": BadgeCheckIcon,
  docuseal: DocuSealLogo,
  turnstile: CloudflareLogo,
  recaptcha: ReCaptchaLogo,
  hcaptcha: HCaptchaLogo,
};

/** The integrations that are connected by signing in at the provider. */
const OAUTH_INSTALL: Partial<Record<string, string>> = {
  zoom: "zoom",
  gcal: "google",
  outlook: "outlook",
  slack: "slack",
};

type DetailPageProps = {
  params: Promise<{ slug: string }>;
};

export async function generateMetadata({
  params,
}: DetailPageProps): Promise<Metadata> {
  const { slug } = await params;
  const integration = getIntegration(slug);
  if (!integration) return pageTitle("pages.titles.notFound");
  const t = await getTranslations("pages.settingsIntegrationsSlug.page");
  return { title: t("metaTitle", { name: integration.name }) };
}

export default async function IntegrationDetailPage({
  params,
}: DetailPageProps) {
  await requirePagePermission("integrations:manage");
  const { slug } = await params;

  const integration = getIntegration(slug);
  if (!integration) notFound();

  // Automation entries live in the developers surface, not here.
  if (integration.externalHref) redirect(integration.externalHref as Route);

  const { organization, role } = await getWorkspaceContext();
  const demoLocked = isDemoMode();
  const canEdit = (role === "owner" || role === "admin") && !demoLocked;

  const tWebhookEvents = await getTranslations("labels.webhooks.events");
  const eventOptions = WEBHOOK_EVENTS.map((event) => ({
    value: event,
    label: tWebhookEvents(webhookEventLabelKey(event)),
  }));

  const appUrl = getHarlyPublicOrigin();
  const webhookUrl = appUrl
    ? `${appUrl}/api/webhooks/cal?ws=${organization.id}`
    : null;

  const statuses = await getIntegrationStatuses(organization.id);
  const healthKey = integrationHealthKeyForSlug(integration.slug);
  const t = await getTranslations("pages.settingsIntegrationsSlug.page");
  const tNav = await getTranslations("shell.settingsNav");

  // Test, last problem and activity, the same for every provider.
  const manifest = INTEGRATION_CATALOG.find((entry) =>
    (entry.slugs as readonly string[]).includes(integration.slug),
  );
  const check = manifest
    ? (await getIntegrationHub()).find((entry) => entry.key === manifest.key)
    : undefined;
  const signIn = manifest ? OAUTH_INSTALL[manifest.key] : undefined;
  const statusRow =
    check && check.state !== "not_connected" && !demoLocked ? (
      <ul className="border-y border-hairline">
        <IntegrationRow
          entry={check}
          onOwnPage
          reconnectHref={canEdit && signIn ? `/api/integrations/${signIn}/install?ws=${organization.id}` : undefined}
        />
      </ul>
    ) : null;

  const panel = await renderPanel(integration, {
    organizationId: organization.id,
    canEdit,
    eventOptions,
    webhookUrl,
    health: healthKey ? statuses.health[healthKey] : undefined,
  });

  return (
    // The integration header carries the one way back to the catalogue.
    <div className="space-y-6">
      {demoLocked ? (
        <DemoLockedNotice>{t("demoLocked")}</DemoLockedNotice>
      ) : null}

      {panel ? (
        <StatusRowProvider row={statusRow}>{panel}</StatusRowProvider>
      ) : (
        <ComingSoon
          integration={integration}
          title={t("comingSoon")}
          description={t("comingSoonDescription")}
          backLabel={tNav("integrations")}
        />
      )}
    </div>
  );
}

function ComingSoon({
  integration,
  title,
  description,
  backLabel,
}: {
  integration: IntegrationDefinition;
  title: string;
  description: string;
  backLabel: string;
}) {
  const Logo = DETAIL_LOGOS[integration.slug];
  return (
    <>
      <PageHeader
        className="border-b border-hairline pb-6"
        back={{ href: "/settings/integrations", label: backLabel }}
        leading={
          <BrandTile
            size="xl"
            logo={Logo}
            logoClassName={integration.logoClassName}
            surface={integration.tileSurface}
          />
        }
        title={integration.name}
        description={integration.detail}
      />
      <EmptyState variant="filtered" title={title} description={description} />
    </>
  );
}

async function renderPanel(
  integration: IntegrationDefinition,
  ctx: {
    organizationId: string;
    canEdit: boolean;
    eventOptions: { value: string; label: string }[];
    webhookUrl: string | null;
    health?: IntegrationHealthView;
  },
): Promise<ReactNode | null> {
  switch (integration.slug) {
    case "cal": {
      const status = await getWorkspaceCalStatus(ctx.organizationId);
      return (
        <CalConnectPanel
          status={status}
          canEdit={ctx.canEdit}
          webhookUrl={ctx.webhookUrl}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "google-calendar": {
      const [status, outlookWrites, readMembers] = await Promise.all([
        getWorkspaceGCalStatus(ctx.organizationId),
        outlookIsWriter(ctx.organizationId),
        memberCalendarsChoice(ctx.organizationId),
      ]);
      return (
        <GCalConnectPanel
          outlookWrites={outlookWrites}
          readMembers={readMembers}
          health={ctx.health}
          status={status}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "google-meet": {
      const status = await getWorkspaceGCalStatus(ctx.organizationId);
      return (
        <GoogleMeetConnectPanel
          health={ctx.health}
          status={status}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "jitsi": {
      const status = await getWorkspaceJitsiStatus(ctx.organizationId);
      return (
        <JitsiConnectPanel
          health={ctx.health}
          status={status}
          canEdit={ctx.canEdit}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "slack": {
      const status = await getWorkspaceSlackStatus(ctx.organizationId);
      return (
        <SlackConnectPanel
          health={ctx.health}
          status={status}
          events={ctx.eventOptions}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "discord":
    case "teams-notifications": {
      const status = await getWorkspaceChatStatus(ctx.organizationId);
      return (
        <ChatWebhookPanel
          provider={integration.slug === "discord" ? "discord" : "teams"}
          available={integration.slug === "discord" || teamsSupported()}
          status={status}
          events={ctx.eventOptions}
          canEdit={ctx.canEdit}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "telegram": {
      const status = await getWorkspaceTelegramStatus(ctx.organizationId);
      return (
        <TelegramConnectPanel
          health={ctx.health}
          status={status}
          events={ctx.eventOptions}
          canEdit={ctx.canEdit}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "outlook":
    case "outlook-calendar": {
      const [status, google, accountKind, readMembers] = await Promise.all([
        getWorkspaceOutlookStatus(ctx.organizationId),
        getWorkspaceGCalStatus(ctx.organizationId),
        outlookAccountKind(ctx.organizationId),
        memberCalendarsChoice(ctx.organizationId),
      ]);
      return (
        <OutlookConnectPanel
          accountKind={accountKind}
          readMembers={readMembers}
          googleConnected={google.enabled && google.hasRefreshToken}
          health={ctx.health}
          status={status}
          events={ctx.eventOptions}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          name={integration.name}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "microsoft-teams": {
      const status = await getWorkspaceOutlookStatus(ctx.organizationId);
      return (
        <MicrosoftTeamsConnectPanel
          health={ctx.health}
          status={status}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "zoom": {
      const config = await getZoomConfig(ctx.organizationId);
      return (
        <ZoomConnectPanel
          health={ctx.health}
          config={config}
          canEdit={ctx.canEdit}
          workspaceId={ctx.organizationId}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "harly-sign": {
      const status = await getWorkspaceEsignStatus(ctx.organizationId);
      return (
        <HarlySignConnectPanel
          status={status}
          canEdit={ctx.canEdit}
          tileSurface={integration.tileSurface}
          description={integration.detail}
          docusealConnected={status.enabled && status.hasToken}
        />
      );
    }
    case "docuseal": {
      const status = await getWorkspaceEsignStatus(ctx.organizationId);
      const webhookUrl = status.webhookSecret
        ? buildEsignWebhookUrl(getEsignWebhookBaseUrl(), ctx.organizationId)
        : null;
      return (
        <EsignConnectPanel
          health={ctx.health}
          status={status}
          canEdit={ctx.canEdit}
          webhookUrl={webhookUrl}
          webhookSecret={status.webhookSecret}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    case "turnstile":
    case "recaptcha":
    case "hcaptcha": {
      const status = await getWorkspaceCaptchaStatus(ctx.organizationId);
      return (
        <CaptchaConnectPanel
          provider={integration.slug}
          status={status}
          canEdit={ctx.canEdit}
          tileSurface={integration.tileSurface}
          description={integration.detail}
        />
      );
    }
    default:
      return null;
  }
}
