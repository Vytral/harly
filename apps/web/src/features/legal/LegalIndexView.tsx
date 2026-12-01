import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { CookiePreferencesButton } from "@/components/CookiePreferencesButton";
import { getLegalPageTitles, type LegalIndexData } from "@/features/legal/data";

const PAGE_DESCRIPTION_KEYS: Record<string, string> = {
  "privacy-policy": "privacyPolicy",
  "terms-of-service": "termsOfService",
  "cookie-policy": "cookiePolicy",
  "candidate-notice": "candidateNotice",
  "ai-transparency-notice": "aiTransparencyNotice",
};

/**
 * The /legal index: a branded landing that lists every published legal page.
 * Shares the header/footer/type treatment with LegalPageView so the two read
 * as one surface. Animates in on load (auth-card-enter / auth-stagger).
 */
export async function LegalIndexView({
  data,
  legalBasePath,
  careersHref,
}: {
  data: LegalIndexData;
  legalBasePath: string;
  careersHref: string;
}) {
  const t = await getTranslations("features.legal.legalIndexView");
  const titles = await getLegalPageTitles();
  const descriptionKey = (slug: string) => PAGE_DESCRIPTION_KEYS[slug];
  return (
    <div className="min-h-screen bg-warm-paper text-foreground">
      <header className="sticky top-0 z-30 border-b border-hairline bg-warm-paper/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-4">
          <a
            href={careersHref as Route}
            className="flex items-center gap-2.5 transition-opacity hover:opacity-80"
          >
            {data.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={data.logoUrl}
                alt={data.workspaceName}
                className="h-7 w-auto max-w-[120px] object-contain"
              />
            ) : (
              <span
                className="inline-flex size-7 items-center justify-center rounded-lg text-xs font-bold text-white"
                style={{ backgroundColor: data.primaryColor }}
              >
                {data.workspaceName.slice(0, 2).toUpperCase()}
              </span>
            )}
            <span className="text-sm font-semibold text-foreground">
              {data.workspaceName}
            </span>
          </a>
          <a
            href={careersHref as Route}
            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("backToCareers")}
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-12">
        <div className="auth-card-enter mb-10">
          <span className="inline-block rounded-full bg-sage-wash/40 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-near-ink">
            {t("legal")}
          </span>
          <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            {t("title")}
          </h1>
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
            {t("intro", { workspaceName: data.workspaceName })}
          </p>
        </div>

        {data.publishedSlugs.length > 0 ? (
          <div className="auth-stagger grid gap-3 sm:grid-cols-2">
            {data.publishedSlugs.map((slug) => (
              <a
                key={slug}
                href={`${legalBasePath}/${slug}` as Route}
                className="group flex flex-col gap-1.5 rounded-2xl border border-hairline bg-pure-snow p-5 transition-[transform,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-[0_8px_30px_rgba(23,23,23,0.06)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-foreground">
                    {titles[slug] ?? slug}
                  </h2>
                  <span
                    aria-hidden
                    className="text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
                  >
                    →
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {descriptionKey(slug)
                    ? t(`pageDescriptions.${descriptionKey(slug)}`)
                    : t("readFullDocument")}
                </p>
              </a>
            ))}
          </div>
        ) : (
          <div className="flex min-h-[14rem] flex-col items-center justify-center rounded-2xl border border-dashed border-hairline bg-pure-snow px-6 py-12 text-center">
            <span className="mb-3 flex size-11 items-center justify-center rounded-2xl bg-sage-wash/40 text-near-ink">
              <ScaleIcon />
            </span>
            <h2 className="text-sm font-semibold text-foreground">
              {t("noPagesTitle")}
            </h2>
            <p className="mt-1.5 max-w-sm text-sm leading-6 text-muted-foreground">
              {t("noPagesDescription", { workspaceName: data.workspaceName })}
            </p>
          </div>
        )}
      </main>

      <footer className="border-t border-hairline">
        <div className="mx-auto flex max-w-3xl flex-col items-center justify-between gap-3 px-6 py-6 text-xs text-muted-foreground sm:flex-row">
          <span>
            {t("copyright", {
              year: String(new Date().getFullYear()),
              workspaceName: data.workspaceName,
            })}
          </span>
          <div className="flex items-center gap-4">
            <a href={careersHref as Route} className="transition hover:text-foreground">
              {t("careers")}
            </a>
            <CookiePreferencesButton className="hover:text-foreground" />
            {data.websiteUrl && (
              <a
                href={data.websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="transition hover:text-foreground"
              >
                {t("website")}
              </a>
            )}
            {data.hideHarlyBranding ? null : (
              <>
                <span className="text-hairline">·</span>
                <span>
                  {t.rich("poweredBy", {
                    harly: (chunks) => (
                      <a
                        href="https://github.com/Vytral/harly"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-foreground transition hover:text-near-ink"
                      >
                        {chunks}
                      </a>
                    ),
                  })}
                </span>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

function ScaleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M12 3v18M7 21h10M5 7h14M5 7l-2.5 6a3 3 0 0 0 5 0L5 7Zm14 0-2.5 6a3 3 0 0 0 5 0L19 7ZM12 3a2 2 0 1 0 0 .01"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
