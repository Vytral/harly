import type { MetadataRoute } from "next";
import { and, eq } from "drizzle-orm";

import { db, jobs, organization, workspaceSettings } from "@harly/db";
import { normalizeCareerPageConfig } from "@/features/career-page/config";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { boardBasePath, publicBoardLinks } from "@/lib/public-board-urls";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

// Queries the DB at request time; must never be prerendered at build (no DB in
// the image) — otherwise `next build` fails with ECONNREFUSED on :5432.
export const dynamic = "force-dynamic";

/**
 * Indexable boards and their open jobs, at their canonical URLs: the workspace
 * served at the site root is listed as `/` and `/jobs/<slug>`, every other
 * workspace as `/board/<slug>/...`. Boards whose career page turned indexing
 * off are left out, and so are jobs the public board would not show.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = getHarlyPublicOrigin();
  const [workspaces, rootSlug] = await Promise.all([
    db
      .select({ id: organization.id, slug: organization.slug, updatedAt: workspaceSettings.updatedAt, config: workspaceSettings.careerPageConfig })
      .from(organization)
      .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id)),
    getPublicWorkspaceSlug(),
  ]);
  const entries: MetadataRoute.Sitemap = [];
  for (const workspace of workspaces) {
    if (!normalizeCareerPageConfig(workspace.config).seo.indexable) continue;
    const links = publicBoardLinks(boardBasePath(workspace.slug, rootSlug), origin);
    const openJobs = await db
      .select({ slug: jobs.slug, updatedAt: jobs.updatedAt })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, workspace.id), publicJobVisibilityConditions()));
    const newestJob = openJobs.reduce<Date | null>(
      (latest, job) => (!latest || job.updatedAt > latest ? job.updatedAt : latest),
      null,
    );
    const boardUpdated = workspace.updatedAt && newestJob
      ? (workspace.updatedAt > newestJob ? workspace.updatedAt : newestJob)
      : (workspace.updatedAt ?? newestJob ?? undefined);
    entries.push({ url: links.boardUrl, lastModified: boardUpdated, changeFrequency: "weekly", priority: 0.8 });
    entries.push(...openJobs.map((job) => ({ url: links.jobUrl(job.slug), lastModified: job.updatedAt, changeFrequency: "weekly" as const, priority: 0.7 })));
  }
  return entries;
}
