import { OpenRouterConnectFeedback } from "@/features/workspaces/OpenRouterConnectFeedback";
import { AiSettingsCard } from "@/features/workspaces/AiSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { runsOnWorkers, workersAiRefusal } from "@/lib/ai/official-endpoints";
import { getProvider } from "@/lib/ai/providers";
import { Callout } from "@/components/ui/callout";
import { getTranslations } from "@/i18n/server";
import { getAssistantBranding } from "@/lib/ai/assistant-branding";
import { AssistantBrandingCard } from "@/features/workspaces/AssistantBrandingCard";
import { buildIntegrationHealthView } from "@/features/integrations/health/model";
import { getIntegrationHealth } from "@/features/integrations/health/repository";
import { IntegrationHealthNotice } from "@/features/integrations/health/ui/IntegrationHealthNotice";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";
import { isAiUsable } from "@/lib/ai/availability-shared";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.ai");
}

export default async function AiSettingsPage() {
  await requirePagePermission("settings:edit");
  const { organization, role } = await getWorkspaceContext();
  const [status, branding, storedHealth] = await Promise.all([
    getWorkspaceAiStatus(organization.id),
    getAssistantBranding(organization.id),
    getIntegrationHealth(organization.id),
  ]);
  // AI surfaces fall back to their non-AI path when the provider fails; the
  // recorded health is how a broken model or key becomes visible here.
  const health = buildIntegrationHealthView(
    "ai",
    isAiUsable(status),
    storedHealth.ai ?? null,
  );
  const canEdit = role === "owner" || role === "admin";
  const refusal = runsOnWorkers() && status.enabled && status.provider
    ? workersAiRefusal(status.provider, status.baseUrl)
    : null;
  const t = await getTranslations("server.workspaces.aiSettingsActions");

  return (
    <div className="space-y-5">
      <OpenRouterConnectFeedback />
      {refusal && status.provider ? (
        <Callout tone="warning">
          {t(refusal === "provider" ? "workersProviderUnavailable" : "workersEndpointUnavailable", {
            label: getProvider(status.provider)?.label ?? status.provider,
          })}
        </Callout>
      ) : null}
      {health.needsAttention ? (
        <IntegrationHealthNotice
          health={health}
          reconnectHref={canEdit ? "/settings/ai/configure" : undefined}
        />
      ) : null}
      <AiSettingsCard status={status} canEdit={canEdit} />
      <AssistantBrandingCard branding={branding} canEdit={canEdit} />
    </div>
  );
}
