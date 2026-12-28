import "server-only";

import { eq } from "drizzle-orm";

import { db, organization, workspaceSettings } from "@harly/db";

import { listOpenJobsForWorkspaceSlug } from "@/features/jobs/data";
import { requirePermission } from "@/features/workspaces/permissions-server";

import { readStoredDraft } from "./draft";
import { createCareerPreviewToken, readCareerPreviewToken } from "./preview-token";

/** A signed address for the current draft, or null when there is none. */
export async function createCareerPreviewPath(): Promise<string | null> {
  const context = await requirePermission("settings:edit");
  const [row] = await db
    .select({ draft: workspaceSettings.careerPageDraft })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  const draft = readStoredDraft(row?.draft);
  if (!draft) return null;
  return `/preview/career/${createCareerPreviewToken({ workspaceId: context.organization.id, draftId: draft.id })}`;
}

/**
 * What a preview link shows: the draft it was made for, over the same branding
 * and open jobs as the public board. Null for a forged or expired link, and
 * once that draft is published or discarded.
 */
export async function getCareerPreviewData(token: string) {
  const claim = readCareerPreviewToken(token);
  if (!claim) return null;
  const [row] = await db
    .select({ slug: organization.slug, draft: workspaceSettings.careerPageDraft })
    .from(organization)
    .innerJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.id, claim.workspaceId))
    .limit(1);
  const draft = readStoredDraft(row?.draft);
  if (!row || draft?.id !== claim.draftId) return null;
  const { workspace, jobs } = await listOpenJobsForWorkspaceSlug(row.slug);
  return workspace ? { workspace, jobs, config: draft.config } : null;
}
