import "server-only";

import type { Metadata } from "next";
import { getTranslations } from "@/i18n/server";

import type { CareerPageConfig } from "./config";
import { publicJobHtml, type JobHeadings } from "./public-job-html";
import type { WorkspaceBoardBranding } from "@/features/workspaces/board";
import type { Job } from "@harly/db";
import type { Locale } from "@/i18n/config";
import { publicBoardLinks, type PublicBoardLinks } from "@/lib/public-board-urls";
import { getPublicBoardBase } from "@/lib/public-urls";

function origin() {
  const configured =
    process.env.HARLY_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.BETTER_AUTH_URL;
  // A production deployment without a public URL should never publish
  // localhost as its canonical origin. Relative URLs remain valid metadata
  // until the deployment is configured correctly.
  return (configured ?? (process.env.NODE_ENV === "production" ? "" : "http://localhost:3000")).replace(/\/$/, "");
}

function plainText(value: string) {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Canonical URLs for a workspace board. The workspace served at the site root
 * is canonical at `/` and `/jobs/<slug>` even when reached through an old
 * `/board/<slug>` link; other workspaces stay under `/board/<slug>`.
 */
export async function canonicalBoardLinks(workspaceSlug: string): Promise<PublicBoardLinks> {
  return publicBoardLinks(await getPublicBoardBase(workspaceSlug), origin());
}

function robots(indexable: boolean) {
  return indexable ? { index: true, follow: true } : { index: false, follow: true };
}

const HARLY_FAVICON = "/favicon.svg";

/** Open Graph wants language_TERRITORY. */
const OG_LOCALE: Record<Locale, string> = {
  en: "en_US",
  es: "es_ES",
  "pt-BR": "pt_BR",
  de: "de_DE",
  fr: "fr_FR",
  "nl-NL": "nl_NL",
};

export async function publicBoardMetadata(
  workspace: WorkspaceBoardBranding,
  config: CareerPageConfig,
): Promise<Metadata> {
  const t = await getTranslations("server.careerPage.seo");
  const url = (await canonicalBoardLinks(workspace.slug)).boardUrl;
  const title = config.seo.title || workspace.name || t("boardTitleFallback");
  const description =
    config.seo.description ||
    workspace.description ||
    workspace.tagline ||
    t("boardDescription", { name: workspace.name });
  const image = config.seo.socialImageUrl ?? config.hero.imageUrl ?? workspace.heroImageUrl ?? workspace.logoUrl ?? undefined;
  const favicon = config.seo.faviconUrl ?? workspace.logoUrl ?? HARLY_FAVICON;

  return {
    title,
    description,
    robots: robots(config.seo.indexable),
    alternates: { canonical: url },
    icons: favicon ? { icon: favicon } : undefined,
    openGraph: { type: "website", url, title, description, siteName: workspace.name, locale: OG_LOCALE[config.language], images: image ? [{ url: image }] : undefined },
    twitter: { card: image ? "summary_large_image" : "summary", title, description, images: image ? [image] : undefined },
  };
}

export async function publicJobMetadata(
  workspace: WorkspaceBoardBranding,
  config: CareerPageConfig,
  job: Job,
): Promise<Metadata> {
  const t = await getTranslations("server.careerPage.seo");
  const url = (await canonicalBoardLinks(workspace.slug)).jobUrl(job.slug);
  const title = t("jobTitle", { title: job.title, name: workspace.name });
  const description =
    plainText(job.description).slice(0, 180) ||
    t("jobDescription", { title: job.title, name: workspace.name });
  const image = config.seo.socialImageUrl ?? config.hero.imageUrl ?? workspace.heroImageUrl ?? workspace.logoUrl ?? undefined;
  const favicon = config.seo.faviconUrl ?? workspace.logoUrl ?? HARLY_FAVICON;
  return {
    title,
    description,
    robots: robots(config.seo.indexable),
    alternates: { canonical: url },
    icons: favicon ? { icon: favicon } : undefined,
    openGraph: { type: "website", url, title, description, siteName: workspace.name, locale: OG_LOCALE[config.language], images: image ? [{ url: image }] : undefined },
    twitter: { card: image ? "summary_large_image" : "summary", title, description, images: image ? [image] : undefined },
  };
}

const EMPLOYMENT_TYPE: Record<Job["employmentType"], string> = {
  full_time: "FULL_TIME", part_time: "PART_TIME", contract: "CONTRACTOR", internship: "INTERN",
};

const SALARY_UNIT: Record<string, string> = { annual: "YEAR", monthly: "MONTH", hourly: "HOUR" };

const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function eligibleCountries(value: unknown) {
  const codes = Array.isArray(value) ? value : [];
  return codes.flatMap((code) => {
    const name = typeof code === "string" && /^[A-Z]{2}$/.test(code) ? regionNames.of(code) : undefined;
    return name ? [{ "@type": "Country", name }] : [];
  });
}

/** A logo stored by Harly is a path; search engines need the whole address. */
function absoluteUrl(value: string | null, base: string) {
  if (!value) return undefined;
  return URL.canParse(value, base) ? new URL(value, base).toString() : undefined;
}

/**
 * schema.org JobPosting for a public job page. `url` is the job's canonical
 * URL (the same one the page declares as canonical and the sitemap lists), and
 * `identifier` is the job's stable id within the hiring workspace. Null for a
 * job with no text: a posting without a description is not allowed.
 */
export function jobPostingJsonLd(
  workspace: WorkspaceBoardBranding,
  job: Job,
  url: string,
  headings: JobHeadings = { requirements: "Requirements", benefits: "Benefits" },
) {
  const description = publicJobHtml(job, headings);
  if (!description) return null;
  const posting: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    url,
    identifier: { "@type": "PropertyValue", name: workspace.name, value: job.id },
    title: job.title,
    description,
    datePosted: (job.publishedAt ?? job.createdAt).toISOString(),
    employmentType: EMPLOYMENT_TYPE[job.employmentType],
    hiringOrganization: { "@type": "Organization", name: workspace.name, sameAs: workspace.websiteUrl ?? undefined, logo: absoluteUrl(workspace.logoUrl, url) },
    // Candidates apply on Harly's own form, one step from the job page.
    directApply: true,
  };
  if (job.validThrough) posting.validThrough = job.validThrough.toISOString();
  if (job.workplaceType === "remote") {
    posting.jobLocationType = "TELECOMMUTE";
    // None listed means worldwide in Harly, so no country is made up.
    const countries = eligibleCountries(job.remoteEligibleCountries);
    if (countries.length) posting.applicantLocationRequirements = countries;
  } else if (job.location || job.jobLocationCountry) {
    posting.jobLocation = { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: job.location ?? undefined, addressRegion: job.jobLocationRegion ?? undefined, addressCountry: job.jobLocationCountry ?? undefined } };
  }
  const unit = job.salaryPeriod ? SALARY_UNIT[job.salaryPeriod] : undefined;
  if (job.salaryMin != null && job.salaryMax != null && job.currency && unit) {
    posting.baseSalary = { "@type": "MonetaryAmount", currency: job.currency, value: { "@type": "QuantitativeValue", minValue: job.salaryMin, maxValue: job.salaryMax, unitText: unit } };
  }
  return posting;
}

/** Escape JSON before placing it inside an HTML script raw-text element. */
export function serializeJsonLd(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

