import { useTranslations } from "next-intl";

import type { WorkspaceBoardBranding } from "@/features/workspaces/board";
import { PlayfulPositions } from "@/features/career-page/templates/playful/PlayfulPositions";
import { PlayfulTestimonials } from "@/features/career-page/templates/playful/PlayfulTestimonials";
import { PlayfulFaq } from "@/features/career-page/templates/playful/PlayfulFaq";
import { PlayfulGallery } from "@/features/career-page/templates/playful/PlayfulGallery";
import { CareerFooter } from "@/features/career-page/CareerFooter";
import { RichBody } from "@/features/career-page/RichBody";
import { normalizeHex, readableInk } from "@/features/career-page/color";
import type { CareerPageConfig } from "@/features/career-page/config";
import type { Job } from "@/features/career-page/types";

const reveal =
  "duration-700 animate-in fade-in slide-in-from-bottom-3 fill-mode-backwards motion-reduce:animate-none";

export function PlayfulTemplate({
  workspace,
  jobs,
  config,
  boardRoot,
  portalEnabled = false,
}: {
  workspace: WorkspaceBoardBranding & { id: string };
  jobs: Job[];
  config: CareerPageConfig;
  boardRoot: string;
  portalEnabled?: boolean;
}) {
  const t = useTranslations("features.careerPage.playfulTemplate");
  // One brand colour: the career theme accent, which defaults to the
  // workspace primary colour. Text on a fill always gets a readable ink.
  const accent = normalizeHex(config.theme.accent ?? workspace.primaryColor);
  const ctaColor = normalizeHex(config.cta.color ?? accent);
  const overlayFrom = config.hero.overlayFrom ?? `${accent}E6`;
  const overlayTo = config.hero.overlayTo ?? `${accent}00`;
  const headline = config.hero.headline || t("defaultHeadline");
  const heroImage = config.hero.imageUrl ?? workspace.heroImageUrl;
  const logo = workspace.logoUrl;

  return (
    <div className="text-zinc-900 dark:text-zinc-100">
      {/* Hero band */}
      <header className="relative">
        <div
          className="relative h-56 w-full overflow-hidden sm:h-72"
          style={
            heroImage
              ? {
                  backgroundImage: `url(${heroImage})`,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                }
              : { backgroundColor: accent }
          }
        >
          {config.hero.overlay === "gradient" && (
            <div
              className="absolute inset-0"
              style={{
                background: `linear-gradient(90deg, ${overlayFrom} 0%, ${overlayTo} 100%)`,
              }}
            />
          )}
        </div>

        {/* Overlapping logo card */}
        <div className="mx-auto max-w-5xl px-6">
          <div className="relative -mt-12 flex size-24 items-center justify-center overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900 sm:size-28">
            {logo ? (
              <div
                className="size-full"
                style={{
                  backgroundImage: `url(${logo})`,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                }}
              />
            ) : (
              <span
                className="text-3xl font-semibold"
                style={{ color: accent }}
              >
                {workspace.name.charAt(0).toUpperCase()}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Intro + Overview */}
      <section className="mx-auto max-w-5xl px-6 pt-8">
        <div className="grid gap-10 lg:grid-cols-[1.5fr_1fr]">
          <div className={reveal}>
            {/* Nested pill: the outer 4px padding is the inner pill's inset on
                top, right and bottom; segments truncate rather than wrap so a
                long translation keeps the pill shape. */}
            <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-zinc-100 p-1 pl-3 text-xs font-medium leading-4 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              <span className="min-w-0 truncate">{t("eyebrow")}</span>
              <span className="min-w-0 truncate rounded-full bg-white px-2.5 py-0.5 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100">
                {t("eyebrowAccent")}
              </span>
            </span>
            <h1 className="mt-5 text-5xl font-semibold tracking-tight sm:text-6xl">
              {headline}
            </h1>
            {config.intro.body && (
              <div className="mt-5 max-w-xl text-lg leading-relaxed text-zinc-600 dark:text-zinc-400">
                <RichBody html={config.intro.body} />
              </div>
            )}
            {config.intro.chips.length > 0 && (
              <div className="mt-6 flex flex-wrap gap-2.5">
                {config.intro.chips.map((chip) => (
                  <span
                    key={chip.label}
                    className="inline-flex items-center rounded-full border border-zinc-200 px-3.5 py-1.5 text-sm text-zinc-700 dark:border-zinc-700 dark:text-zinc-300"
                  >
                    {chip.label}
                  </span>
                ))}
              </div>
            )}
          </div>

          {config.overview.enabled && config.overview.stats.length > 0 && (
            <aside
              className={`rounded-3xl border border-zinc-200 p-6 shadow-sm dark:border-zinc-800 ${reveal}`}
              style={{ animationDelay: "120ms" }}
            >
              <h2 className="text-lg font-semibold">
                {config.overview.title}
              </h2>
              <dl className="mt-5 space-y-3.5">
                {config.overview.stats.map((stat) => (
                  <div
                    key={stat.label}
                    className="flex items-center justify-between gap-4 text-sm"
                  >
                    <dt className="text-zinc-600 dark:text-zinc-400">
                      {stat.label}
                    </dt>
                    <dd className="text-right font-medium text-zinc-900 dark:text-zinc-100">
                      {stat.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <a
                href="#positions"
                className="mt-6 block rounded-xl bg-zinc-900 px-4 py-2.5 text-center text-sm font-medium text-white transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none dark:bg-zinc-100 dark:text-zinc-900"
              >
                {t("seeOpenPositions")}
              </a>
            </aside>
          )}
        </div>
      </section>

      {/* Gallery */}
      {config.gallery.enabled && config.gallery.images.length > 0 && (
        <section className="mx-auto mt-14 max-w-6xl px-6">
          <PlayfulGallery gallery={config.gallery} />
        </section>
      )}

      {/* Values */}
      {config.values.enabled && config.values.items.length > 0 && (
        <section className="mx-auto mt-16 max-w-5xl px-6">
          <h2 className="text-3xl font-semibold tracking-tight">
            {config.values.title}
          </h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {config.values.items.map((value, i) => (
              <div
                key={value.title}
                className={`rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800 ${reveal}`}
                style={{ animationDelay: `${i * 80}ms` }}
              >
                <span
                  aria-hidden="true"
                  className="block h-1 w-8 rounded-full"
                  style={{ backgroundColor: accent }}
                />
                <h3 className="mt-3 font-semibold tracking-tight">
                  {value.title}
                </h3>
                {value.body && (
                  <p className="mt-1 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {value.body}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Open positions */}
      <section
        id="positions"
        className="mx-auto mt-16 max-w-5xl scroll-mt-8 px-6"
      >
        <h2 className="text-3xl font-semibold tracking-tight">
          {config.positions.title}
        </h2>
        <div className="mt-7">
          <PlayfulPositions
            jobs={jobs}
            boardRoot={boardRoot}
            accent={accent}
            // Keep the Playful layout focused on the original department filter.
            // Location and employment type filters belong to the structured
            // Ashby template, where they have a dedicated sidebar.
            filters={
              config.positions.filters.includes("department")
                ? ["department"]
                : []
            }
          />
        </div>
      </section>

      {/* Testimonials */}
      {config.testimonials.enabled && config.testimonials.items.length > 0 && (
        <section className="mx-auto mt-16 max-w-5xl px-6">
          <h2 className="text-3xl font-semibold tracking-tight">
            {config.testimonials.title}
          </h2>
          <div className="mt-8">
            <PlayfulTestimonials
              items={config.testimonials.items}
              accent={accent}
            />
          </div>
        </section>
      )}

      {/* FAQ */}
      {config.faq.enabled && config.faq.items.length > 0 && (
        <section className="mx-auto mt-16 max-w-5xl px-6">
          <h2 className="text-3xl font-semibold tracking-tight">
            {config.faq.title}
          </h2>
          <div className="mt-8">
            <PlayfulFaq items={config.faq.items} accent={accent} />
          </div>
        </section>
      )}

      {/* CTA banner */}
      {config.cta.enabled && (
        <section className="mx-auto mt-14 max-w-5xl px-6">
          <div
            className="relative overflow-hidden rounded-3xl px-8 py-10"
            style={{ backgroundColor: `${ctaColor}1A` }}
          >
            <span
              className="absolute -right-10 -top-10 size-44 rounded-full opacity-30"
              style={{ backgroundColor: ctaColor }}
            />
            <div className="relative flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-xl font-semibold tracking-tight">
                  {config.cta.title}
                </h3>
                {config.cta.body && (
                  <p className="mt-1 max-w-xl text-zinc-600 dark:text-zinc-300">
                    {config.cta.body}
                  </p>
                )}
              </div>
              {workspace.websiteUrl && (
                <a
                  href={workspace.websiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl px-5 py-2.5 text-sm font-semibold transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none"
                  style={{ backgroundColor: ctaColor, color: readableInk(ctaColor) }}
                >
                  {t("getInTouch")}
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      <footer className="mx-auto mt-20 max-w-5xl px-6 pb-12">
        <div className="border-t border-zinc-100 pt-6 dark:border-zinc-800">
          <CareerFooter
            config={config}
            workspaceName={workspace.name}
            maxWidth="max-w-5xl"
            portalEnabled={portalEnabled}
            legalBasePath={boardRoot === "/" ? "/legal" : `${boardRoot}/legal`}
          />
        </div>
      </footer>
    </div>
  );
}
