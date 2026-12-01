import { Suspense } from "react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { isDemoMode } from "@harly/config";
import { DemoPortalEntry } from "@/features/demo/DemoPortalEntry";
import { PortalLoginForm } from "@/features/portal/PortalLoginForm";
import { PortalAuthShell, getPortalAuthBrand } from "@/features/portal/PortalAuthShell";
import { getSinglePortalWorkspace } from "@/lib/portal-auth";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { getWorkspaceEmailSender } from "@/lib/email";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const brand = await getPortalAuthBrand();
  if (!brand) return {};
  const t = await getTranslations("pages.portalLogin.page");
  return {
    title: t("metadataTitle", { orgName: brand.name }),
    icons: {
      icon: brand.logo ?? "/favicon.svg",
    },
  };
}

export default async function PortalLoginPage() {
  const t = await getTranslations("pages.portalLogin.page");
  const workspace = await getSinglePortalWorkspace();

  if (!workspace) {
    return (
      <PortalAuthShell brand={null} title={t("unavailableTitle")} subtitle={t("unavailableBody")}>
        {isDemoMode() ? <DemoPortalEntry /> : null}
      </PortalAuthShell>
    );
  }

  const [brand, methods, sender] = await Promise.all([
    getPortalAuthBrand(),
    getPortalAuthMethods(workspace.id),
    getWorkspaceEmailSender(workspace.id).catch(() => null),
  ]);

  return (
    <PortalAuthShell brand={brand} title={t("welcomeBack")} subtitle={t("signInSubtitle")}>
      {isDemoMode() ? <div className="mb-6"><DemoPortalEntry /></div> : null}
      <Suspense>
        <PortalLoginForm
          methods={{
            password: methods.password,
            magicLink: methods.magicLink,
            google: methods.oauth.google,
            github: methods.oauth.github,
            linkedin: methods.oauth.linkedin,
            passkey: methods.passkey,
            accessCode: methods.accessCode,
            emailReset: methods.password && Boolean(sender),
          }}
        />
      </Suspense>
    </PortalAuthShell>
  );
}
