"use client";

import { useTranslations } from "next-intl";
import { CookiePreferencesButton } from "@/components/CookiePreferencesButton";
import { SocialIcon, socialLabel } from "@/features/career-page/social-icons";
import type { CareerSocialLink } from "@/features/career-page/config";

type LegalLinkKey = "privacyPolicy" | "termsOfService" | "cookiePolicy" | "candidateNotice" | "aiTransparency";

const LEGAL_LINK_KEYS: Record<string, LegalLinkKey> = {
  "privacy-policy": "privacyPolicy",
  "terms-of-service": "termsOfService",
  "cookie-policy": "cookiePolicy",
  "candidate-notice": "candidateNotice",
  "ai-transparency-notice": "aiTransparency",
};

type PortalFooterProps = {
  orgName: string;
  socials: CareerSocialLink[];
  legalLinks: string[];
  year: number;
  /** The workspace removed Harly branding from candidate-facing pages. */
  hideHarlyBranding?: boolean;
};

export function PortalFooter({
  orgName,
  socials,
  legalLinks,
  year,
  hideHarlyBranding = false,
}: PortalFooterProps) {
  const t = useTranslations("features.portal.PortalFooter");
  const visibleSocials = socials.filter((s) => s.url.trim());

  return (
    <footer className="border-t border-hairline pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
      {/* One row: the header already carries the logo. */}
      <div className="mx-auto flex max-w-5xl flex-col items-center gap-3 px-4 py-4 text-caption text-soft-ink sm:flex-row sm:justify-between sm:px-6">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 sm:justify-start">
          <p>{t("copyright", { year, orgName })}</p>
          {legalLinks.map((slug) => (
            <a key={slug} href={`/legal/${slug}`} className="transition-colors hover:text-near-ink">
              {LEGAL_LINK_KEYS[slug] ? t(LEGAL_LINK_KEYS[slug]) : slug}
            </a>
          ))}
          <CookiePreferencesButton className="hover:text-near-ink" />
        </div>
        <div className="flex items-center gap-3">
          {visibleSocials.map((s, i) => (
            <a
              key={`${s.platform}-${i}`}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={socialLabel(s.platform)}
              title={socialLabel(s.platform)}
              className="flex size-7 items-center justify-center rounded-full text-soft-ink transition-colors hover:text-near-ink"
            >
              <SocialIcon platform={s.platform} className="size-3.5" />
            </a>
          ))}
          {hideHarlyBranding ? null : (
            <a
              href="https://github.com/Vytral/harly"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 transition-colors hover:text-near-ink"
            >
              {t("poweredBy")}
              <span className="font-semibold text-near-ink">Harly</span>
            </a>
          )}
        </div>
      </div>
    </footer>
  );
}
