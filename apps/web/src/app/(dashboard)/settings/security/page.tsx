import { isDemoMode } from "@harly/config";
import { getTranslations } from "next-intl/server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAuditLogs, getWorkspaceSecuritySettings } from "@/features/security/data";
import { getOAuthProviderStatus, listOAuthProvidersAction, getEnabledLoginMethodsAction } from "@/features/security/actions";
import { listSSOProvidersAction } from "@/features/security/sso-actions";
import { getConfiguredLoginMethods } from "@/features/auth/login-methods.server";
import { SsoCard } from "@/features/security/SsoCard";
import { LoginMethodsCard } from "@/features/security/LoginMethodsCard";
import { AuditLogsCard } from "@/features/security/AuditLogsCard";
import { Force2FACard } from "@/features/security/Force2FACard";
import { ScimProvisioningCard } from "@/features/security/ScimProvisioningCard";
import { listScimTokensAction } from "@/features/security/scim-actions";
import { DemoLockedNotice } from "@/features/demo/DemoLockedNotice";
import { AdvancedSecurityCard } from "@/features/security/AdvancedSecurityCard";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.security");
}

export default async function SecuritySettingsPage() {
  const t = await getTranslations("pages.settingsSecurity.page");
  await requirePagePermission("security:manage");
  const { organization, roleKey } = await getWorkspaceContext();

  const [securitySettings, auditLogRows, providerStatus, existingConfigs, ssoProviders, scimTokens, configuredLoginMethods, enabledLoginMethods] =
    await Promise.all([
      getWorkspaceSecuritySettings(organization.id),
      getWorkspaceAuditLogs(organization.id),
      getOAuthProviderStatus(),
      listOAuthProvidersAction(),
      listSSOProvidersAction(),
      listScimTokensAction(),
      getConfiguredLoginMethods(),
      getEnabledLoginMethodsAction(),
    ]);

  const isOwner = roleKey === "owner";
  const demoLocked = isDemoMode();
  const canMutate = isOwner && !demoLocked;
  const canExportAuditLog = await can("dsar:manage");

  return (
    <div className="space-y-6">
      {demoLocked ? (
        <DemoLockedNotice>{t("demoLocked")}</DemoLockedNotice>
      ) : null}
      <Force2FACard enabled={securitySettings.require2fa} isOwner={canMutate} />
      <AdvancedSecurityCard settings={securitySettings} isOwner={canMutate} />
      <SsoCard
        providerConfigs={providerStatus}
        existingConfigs={existingConfigs}
        ssoProviders={ssoProviders}
      />
      <LoginMethodsCard
        configured={configuredLoginMethods}
        enabledMethods={enabledLoginMethods}
        isOwner={canMutate}
      />
      <ScimProvisioningCard tokens={scimTokens} workspaceId={organization.id} isOwner={canMutate} />
      <AuditLogsCard
        logs={auditLogRows}
        canExport={canExportAuditLog}
      />
    </div>
  );
}
