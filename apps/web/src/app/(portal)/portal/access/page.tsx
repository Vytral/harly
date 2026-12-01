import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { AccessCodeForm } from "@/features/portal/PortalCodeForms";
import { PortalAuthShell, getPortalAuthBrand } from "@/features/portal/PortalAuthShell";
import { AuthNotice } from "@/app/(auth)/_components/auth-shell";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.portalAccess.page");
  return {
    title: t("title"),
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
  const t = await getTranslations("pages.portalAccess.page");
  const params = await searchParams;
  const code = Array.isArray(params.code) ? (params.code[0] ?? "") : (params.code ?? "");
  const brand = await getPortalAuthBrand();

  return (
    <PortalAuthShell brand={brand} title={t("title")} subtitle={t("description")} backToSignIn>
      {brand ? (
        <AccessCodeForm initialCode={code} />
      ) : (
        <AuthNotice tone="danger">{t("unavailable")}</AuthNotice>
      )}
    </PortalAuthShell>
  );
}
