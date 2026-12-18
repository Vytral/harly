import { and, eq, gte, isNull, lte, or } from "drizzle-orm";

import { jobs } from "@harly/db";

/**
 * Conditions a job must meet to appear publicly (career page, sitemap,
 * publishable API keys): open, not trashed, already published and not past
 * its closing date. Null dates preserve legacy open jobs that predate
 * publication scheduling.
 *
 * Kept in its own module, free of server-only dependencies, so services can
 * import it without loading the whole jobs data layer.
 */
export function publicJobVisibilityConditions(now = new Date()) {
  return and(
    eq(jobs.status, "open"),
    eq(jobs.visibility, "public"),
    isNull(jobs.deletedAt),
    or(isNull(jobs.publishedAt), lte(jobs.publishedAt, now)),
    or(isNull(jobs.validThrough), gte(jobs.validThrough, now)),
  );
}

/**
 * The same rule as `publicJobVisibilityConditions`, for a job row already in
 * memory: open, already published and not past its closing date.
 */
export function isJobOpenForApplications(
  job: {
    status: string;
    visibility?: string;
    publishedAt: Date | null;
    validThrough: Date | null;
  },
  now = new Date(),
  requirePublic = false,
): boolean {
  return (
    job.status === "open" &&
    (!requirePublic || job.visibility === "public") &&
    (!job.publishedAt || job.publishedAt.getTime() <= now.getTime()) &&
    (!job.validThrough || job.validThrough.getTime() >= now.getTime())
  );
}
