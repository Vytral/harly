import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";

import { db, jobs, organization, workspaceSettings, type Job } from "@harly/db";

import { normalizeCareerPageConfig } from "@/features/career-page/config";
import { publicJobHtml, stripControlCharacters, type JobHeadings } from "@/features/career-page/public-job-html";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { translatorFor } from "@/i18n/translator";
import type { PublicBoardLinks } from "@/lib/public-board-urls";
import { getPublicBoardLinks } from "@/lib/public-urls";

/**
 * "Job feed for boards that accept XML": the open jobs of one workspace in the
 * Indeed-style layout many boards read. It carries what the career page shows
 * and no id or person of the workspace.
 */

/** Newest first; a larger board would make every read expensive. */
export const MAX_FEED_JOBS = 1000;

const JOB_TYPE: Record<Job["employmentType"], string> = {
  full_time: "fulltime",
  part_time: "parttime",
  contract: "contract",
  internship: "internship",
};

const REMOTE_TYPE: Partial<Record<Job["workplaceType"], string>> = {
  remote: "Fully remote",
  hybrid: "Hybrid remote",
};

const SALARY_PERIOD: Record<string, string> = { annual: "per year", monthly: "per month", hourly: "per hour" };

export type FeedJob = Pick<
  Job,
  | "slug" | "title" | "description" | "requirements" | "benefits" | "contentSections"
  | "employmentType" | "workplaceType" | "location" | "jobLocationRegion" | "jobLocationCountry"
  | "salaryMin" | "salaryMax" | "currency" | "salaryPeriod" | "publishedAt" | "createdAt" | "validThrough"
>;

/** CDATA keeps markup and ampersands as written; only its own end has to be split. */
export function cdata(value: string): string {
  return `<![CDATA[${stripControlCharacters(value).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

function element(name: string, value: string | null | undefined): string {
  return value ? `<${name}>${cdata(value)}</${name}>` : "";
}

function salary(job: FeedJob): string | null {
  const amounts = [job.salaryMin, job.salaryMax].filter((value) => value != null);
  if (!amounts.length || !job.currency) return null;
  const range = [...new Set(amounts)].join(" - ");
  const period = job.salaryPeriod ? SALARY_PERIOD[job.salaryPeriod] : undefined;
  return [job.currency, range, period].filter(Boolean).join(" ");
}

export function buildJobFeed(input: {
  company: string;
  links: PublicBoardLinks;
  jobs: FeedJob[];
  headings: JobHeadings;
  lastChangedAt: Date | null;
}): string {
  const entries = input.jobs.flatMap((job) => {
    const description = publicJobHtml(job, input.headings);
    // Boards refuse a job with no text.
    if (!description) return [];
    const fields = [
      element("title", job.title),
      element("date", (job.publishedAt ?? job.createdAt).toUTCString()),
      element("referencenumber", job.slug),
      element("url", input.links.jobUrl(job.slug)),
      element("company", input.company),
      element("city", job.location),
      element("state", job.jobLocationRegion),
      element("country", job.jobLocationCountry),
      element("remotetype", REMOTE_TYPE[job.workplaceType]),
      element("description", description),
      element("jobtype", JOB_TYPE[job.employmentType]),
      element("salary", salary(job)),
      element("expirationdate", job.validThrough?.toUTCString()),
    ];
    return [`<job>${fields.join("")}</job>`];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<source>",
    element("publisher", input.company),
    element("publisherurl", input.links.boardUrl),
    element("lastBuildDate", input.lastChangedAt?.toUTCString()),
    ...entries,
    "</source>",
    "",
  ].join("\n");
}

/** Null when there is no such workspace or it has not turned the feed on. */
export async function readJobFeed(workspaceSlug: string): Promise<string | null> {
  const [workspace] = await db
    .select({
      id: organization.id,
      name: organization.name,
      enabled: workspaceSettings.jobFeedEnabled,
      careerConfig: workspaceSettings.careerPageConfig,
    })
    .from(organization)
    .innerJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);
  if (!workspace?.enabled) return null;

  const rows = await db
    .select({
      slug: jobs.slug,
      title: jobs.title,
      description: jobs.description,
      requirements: jobs.requirements,
      benefits: jobs.benefits,
      contentSections: jobs.contentSections,
      employmentType: jobs.employmentType,
      workplaceType: jobs.workplaceType,
      location: jobs.location,
      jobLocationRegion: jobs.jobLocationRegion,
      jobLocationCountry: jobs.jobLocationCountry,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      currency: jobs.currency,
      salaryPeriod: jobs.salaryPeriod,
      publishedAt: jobs.publishedAt,
      createdAt: jobs.createdAt,
      validThrough: jobs.validThrough,
      updatedAt: jobs.updatedAt,
    })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspace.id), publicJobVisibilityConditions()))
    .orderBy(desc(sql`coalesce(${jobs.publishedAt}, ${jobs.createdAt})`), desc(jobs.id))
    .limit(MAX_FEED_JOBS);

  const language = normalizeCareerPageConfig(workspace.careerConfig).language;
  const t = translatorFor(language, "features.careerPage.jobOverviewBody");
  return buildJobFeed({
    company: workspace.name,
    links: await getPublicBoardLinks(workspaceSlug),
    jobs: rows,
    headings: { requirements: t("requirements"), benefits: t("benefits") },
    lastChangedAt: rows.reduce<Date | null>((latest, job) => (!latest || job.updatedAt > latest ? job.updatedAt : latest), null),
  });
}

export async function jobFeedResponse(workspaceSlug: string | null, request: Request): Promise<Response> {
  const xml = workspaceSlug ? await readJobFeed(workspaceSlug) : null;
  if (xml === null) {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const etag = `"${createHash("sha256").update(xml).digest("base64url")}"`;
  const headers = {
    "Cache-Control": "public, max-age=300",
    ETag: etag,
    "X-Robots-Tag": "noindex",
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(xml, { headers: { ...headers, "Content-Type": "application/xml; charset=utf-8" } });
}
