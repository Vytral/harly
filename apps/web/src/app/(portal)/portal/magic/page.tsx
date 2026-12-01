import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { portalPrimaryButtonClass } from "@/features/portal/portal-form-ui";
import { PortalAuthShell, getPortalAuthBrand } from "@/features/portal/PortalAuthShell";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.portalMagic.page");
  return {
    title: t("metadataTitle"),
    // Keep one-time tokens out of referrers and search indexes.
    referrer: "no-referrer",
    robots: { index: false, follow: false },
  };
}

/**
 * Confirmation step for emailed sign-in links. Opening the link only renders
 * this page; the one-time token is consumed by the POST below. Mail scanners
 * and link previewers that prefetch the URL therefore cannot burn it.
 */
export default async function PortalMagicLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const t = await getTranslations("pages.portalMagic.page");
  const params = await searchParams;
  const token = Array.isArray(params.token)
    ? (params.token[0] ?? "")
    : (params.token ?? "");

  const brand = await getPortalAuthBrand();

  return (
    <PortalAuthShell
      brand={brand}
      title={t("title")}
      subtitle={token ? t("description") : t("missingToken")}
      backToSignIn={!token}
    >
      {token ? (
        <form method="post" action="/api/portal/auth/magic">
          <input type="hidden" name="token" value={token} />
          <button type="submit" className={portalPrimaryButtonClass}>
            {t("confirm")}
          </button>
        </form>
      ) : null}
    </PortalAuthShell>
  );
}
