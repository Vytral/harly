import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { ResetPasswordForm } from "@/features/portal/PortalCodeForms";
import { PortalAuthShell, getPortalAuthBrand } from "@/features/portal/PortalAuthShell";
import { AuthNotice } from "@/app/(auth)/_components/auth-shell";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.portalReset.page");
  return {
    title: t("metadataTitle"),
    // Keep one-time codes out of referrers and search indexes.
    referrer: "no-referrer",
    robots: { index: false, follow: false },
  };
}

export default async function PortalCodePage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const t = await getTranslations("pages.portalReset.page");
  const params = await searchParams;
  const code = Array.isArray(params.code) ? (params.code[0] ?? "") : (params.code ?? "");
  const brand = await getPortalAuthBrand();

  return (
    <PortalAuthShell brand={brand} title={t("title")} subtitle={t("linkWorksOnce")} backToSignIn>
      {brand ? (
        <ResetPasswordForm code={code} />
      ) : (
        <AuthNotice tone="danger">{t("unavailable")}</AuthNotice>
      )}
    </PortalAuthShell>
  );
}
