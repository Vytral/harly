import "server-only";

import { eq } from "drizzle-orm";
import { cache } from "react";

import { db, organization, workspaceSettings } from "@harly/db";
import type { Locale } from "@/i18n/config";
import { careerSiteForPath } from "@/lib/public-board-urls";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

import { normalizeCareerPageConfig } from "./config";

/**
 * The language a workspace's career site renders in (CareerPageConfig.language,
 * English when never set), or null when the workspace does not exist.
 */
export const getCareerSiteLocale = cache(async function getCareerSiteLocale(
  workspaceSlug: string,
): Promise<Locale | null> {
  const [row] = await db
    .select({ config: workspaceSettings.careerPageConfig })
    .from(organization)
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);
  if (!row) return null;
  return normalizeCareerPageConfig(row.config).language;
});

/**
 * The career-site language for a request path, or null when the path is not
 * a public career page (the app, the portal and the API keep the visitor's
 * own language).
 */
export async function careerSiteLocaleForPath(pathname: string | null | undefined): Promise<Locale | null> {
  const site = careerSiteForPath(pathname);
  if (!site) return null;
  const slug = site.kind === "root" ? await getPublicWorkspaceSlug() : site.workspaceSlug;
  return slug ? getCareerSiteLocale(slug) : null;
}
