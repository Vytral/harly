import "server-only";

import { eq } from "drizzle-orm";

import { db, organization, workspaceSettings } from "@harly/db";

import { getPublicWorkspaceSlug } from "@/lib/public-workspace";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

/** What Settings > Hiring shows: whether the feed is on and where it answers. */
export async function getJobFeedSettings(workspaceId: string): Promise<{ enabled: boolean; url: string }> {
  const [[row], rootSlug] = await Promise.all([
    db
      .select({ slug: organization.slug, enabled: workspaceSettings.jobFeedEnabled })
      .from(organization)
      .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
      .where(eq(organization.id, workspaceId))
      .limit(1),
    getPublicWorkspaceSlug(),
  ]);
  const path = row?.slug === rootSlug ? "/jobs.xml" : `/board/${row?.slug}/feed.xml`;
  return { enabled: row?.enabled === true, url: `${getHarlyPublicOrigin()}${path}` };
}
