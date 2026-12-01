import Link from "next/link";
import type { Route } from "next";
import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";

import { db, organization, workspaceSettings } from "@harly/db";
import { AuthCard } from "@/app/(auth)/_components/auth-shell";
import { LanguageSelector } from "@/i18n/LanguageSelector";
import { getSinglePortalWorkspace } from "@/lib/portal-auth";

export type PortalAuthBrand = {
  name: string;
  logo: string | null;
  tagline: string | null;
  hideHarlyBranding: boolean;
};

/** The company a candidate signs in to: name, square logo and tagline. */
export async function getPortalAuthBrand(): Promise<PortalAuthBrand | null> {
  const workspace = await getSinglePortalWorkspace();
  if (!workspace) return null;
  const [row] = await db
    .select({
      name: organization.name,
      logo: organization.logo,
      tagline: workspaceSettings.tagline,
      hideHarlyBranding: workspaceSettings.hideHarlyBranding,
    })
    .from(organization)
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.id, workspace.id))
    .limit(1);
  return row ? { ...row, hideHarlyBranding: row.hideHarlyBranding ?? false } : null;
}

/**
 * The one chrome for candidate sign-in screens (login, access code, magic
 * link, password reset): the company's logo and name above a centred card on
 * the warm paper canvas, the same card and fields as the staff screens, and a
 * quiet "Powered by Harly" line unless the workspace removed Harly branding.
 * Every state keeps a way back to sign in.
 */
export async function PortalAuthShell({
  brand,
  title,
  subtitle,
  children,
  backToSignIn = false,
}: {
  brand: PortalAuthBrand | null;
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  /** Show "Back to sign in" under the card (every screen but the login itself). */
  backToSignIn?: boolean;
}) {
  const t = await getTranslations("features.portal.authShell");
  const name = brand?.name ?? t("fallbackName");

  return (
    <div className="flex min-h-screen flex-col bg-warm-paper text-near-ink antialiased">
      <header className="flex justify-end px-4 pt-4 sm:px-8 sm:pt-6">
        <LanguageSelector variant="compact" />
      </header>
      <main className="flex flex-1 flex-col items-center px-4 pb-16 pt-4 sm:justify-center sm:px-6">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          {brand?.logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- workspace logo
            <img src={brand.logo} alt="" className="size-12 rounded-xl object-cover" />
          ) : (
            <span className="grid size-12 place-items-center rounded-xl bg-pure-snow text-title font-semibold text-near-ink shadow-[var(--shadow-card)]">
              {name.charAt(0).toUpperCase()}
            </span>
          )}
          <div>
            <p className="text-title font-semibold text-near-ink">{name}</p>
            {brand?.tagline ? <p className="text-small text-soft-ink">{brand.tagline}</p> : null}
          </div>
        </div>
        <AuthCard
          title={title}
          subtitle={subtitle}
          footer={
            backToSignIn ? (
              <Link href={"/portal/login" as Route} className="font-medium text-near-ink underline-offset-4 hover:underline">
                {t("backToSignIn")}
              </Link>
            ) : undefined
          }
        >
          {children}
        </AuthCard>
        {brand?.hideHarlyBranding ? null : (
          <p className="mt-8 text-caption text-soft-ink">
            {t.rich("poweredBy", { b: (chunks) => <span className="font-medium text-near-ink">{chunks}</span> })}
          </p>
        )}
      </main>
    </div>
  );
}
