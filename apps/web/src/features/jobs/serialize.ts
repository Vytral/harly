import type { Job } from "@harly/db";

import { sanitizeRichHtml } from "@/features/career-page/rich-html";
import type { PublicBoardLinks } from "@/lib/public-board-urls";

import { parseJobContentSections } from "./config";

/**
 * Job shapes for the REST API, the public API and the embed widget. Pure (no
 * database), so the lifecycle service can build event payloads from it too.
 */

/** Recruiter-authored sections, sanitised and ready to render as HTML. */
export function renderedContentSections(job: Pick<Job, "contentSections">) {
  return parseJobContentSections(job.contentSections).map((section) => ({
    id: section.id,
    title: section.title,
    body: sanitizeRichHtml(section.body, { allowEmbeds: false, placeholder: "" }),
  }));
}

export function serializeJob(job: Job) {
  return {
    id: job.id,
    title: job.title,
    slug: job.slug,
    status: job.status,
    visibility: job.visibility,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: renderedContentSections(job),
    requirements: job.requirements,
    benefits: job.benefits,
    keywords: job.keywords,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
    validThrough: job.validThrough?.toISOString() ?? null,
    openings: job.openings,
    closedAt: job.closedAt?.toISOString() ?? null,
    closedReason: job.closedReason,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

/** Fields that never leave the workspace through a browser-exposed key. */
const INTERNAL_JOB_FIELDS = [
  "keywords",
  "createdAt",
  "updatedAt",
  "openings",
  "closedAt",
  "closedReason",
] as const;

/**
 * Job shape for publishable (browser-exposed) keys: only fields that are
 * already public on the career page. Internal sourcing keywords, hiring
 * bookkeeping and audit timestamps stay out.
 */
export function serializeJobForPublishableKey(job: Job) {
  const full = serializeJob(job);
  return Object.fromEntries(
    Object.entries(full).filter(
      ([key]) => !(INTERNAL_JOB_FIELDS as readonly string[]).includes(key),
    ),
  ) as Omit<typeof full, (typeof INTERNAL_JOB_FIELDS)[number]>;
}

/** Serialize a job for the key type that asked for it. */
export function serializeJobForKey(job: Job, keyType: "publishable" | "secret") {
  return keyType === "publishable"
    ? serializeJobForPublishableKey(job)
    : serializeJob(job);
}

/**
 * Public (unauthenticated) job shape for the embed widget / board API. `links`
 * are the workspace's canonical board URLs (`getPublicBoardLinks`), so the
 * workspace served at the site root answers `/jobs/<slug>`, not `/board/...`.
 */
export function serializePublicJob(job: Job, links: PublicBoardLinks) {
  return {
    id: job.id,
    slug: job.slug,
    title: job.title,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: renderedContentSections(job),
    requirements: job.requirements,
    benefits: job.benefits,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    // Public job details (overview) — preferred share / deep-link target.
    hostedJobUrl: links.jobUrl(job.slug),
    // Hosted apply form — only for explicit apply actions.
    hostedApplyUrl: links.applyUrl(job.slug),
    boardUrl: links.boardUrl,
  };
}
