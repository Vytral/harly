import "server-only";

import { eq } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";

import { isDemoMode } from "@harly/config";
import { db, workspaceSettings, organization } from "@harly/db";

import { DEMO_LEGAL_PAGES } from "./demo-legal-content";

const LEGAL_SLUG_MAP: Record<string, string> = {
  "privacy-policy": "privacyPolicy",
  "terms-of-service": "termsOfService",
  "cookie-policy": "cookiePolicy",
  "candidate-notice": "candidateNotice",
  "ai-transparency-notice": "aiTransparencyNotice",
};

export const VALID_LEGAL_SLUGS = Object.keys(LEGAL_SLUG_MAP);

/** Display title for every legal page slug, in the request locale. */
export async function getLegalPageTitles(): Promise<Record<string, string>> {
  const t = await getTranslations("labels.legal.pageTitles");
  return Object.fromEntries(
    VALID_LEGAL_SLUGS.map((slug) => [slug, t(LEGAL_SLUG_MAP[slug])]),
  );
}

/** Demo only: fill pages the workspace has not authored with sample content. */
function withDemoFallback(pages: Record<string, string> | null): Record<string, string> | null {
  if (!isDemoMode()) return pages;
  const merged: Record<string, string> = { ...DEMO_LEGAL_PAGES };
  for (const [k, v] of Object.entries(pages ?? {})) if (v) merged[k] = v;
  return merged;
}

export type LegalPageData = {
  workspaceName: string;
  workspaceSlug: string;
  logoUrl: string | null;
  primaryColor: string;
  websiteUrl: string | null;
  pageTitle: string;
  pageSlug: string;
  content: string;
  /** All published legal page slugs for this workspace , used for footer nav. */
  publishedSlugs: string[];
  /** The workspace removed Harly branding from candidate-facing pages. */
  hideHarlyBranding: boolean;
};

export type LegalIndexData = {
  workspaceName: string;
  workspaceSlug: string;
  logoUrl: string | null;
  primaryColor: string;
  websiteUrl: string | null;
  /** Published legal page slugs for this workspace. */
  publishedSlugs: string[];
  /** The workspace removed Harly branding from candidate-facing pages. */
  hideHarlyBranding: boolean;
};

/**
 * Branding + the list of published legal pages for a workspace, without
 * requiring a specific page. Powers the /legal index. Returns null when the
 * workspace doesn't exist; an empty `publishedSlugs` means nothing is
 * published yet (the index renders an empty state).
 */
export async function getLegalIndexData(
  workspaceSlug: string,
): Promise<LegalIndexData | null> {
  const [ws] = await db
    .select({
      name: organization.name,
      slug: organization.slug,
      logo: organization.logo,
      legalPages: workspaceSettings.legalPages,
      primaryColor: workspaceSettings.primaryColor,
      websiteUrl: workspaceSettings.websiteUrl,
      hideHarlyBranding: workspaceSettings.hideHarlyBranding,
    })
    .from(organization)
    .innerJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, organization.id),
    )
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);

  if (!ws) return null;

  const pages = withDemoFallback(ws.legalPages as Record<string, string> | null);
  const publishedSlugs = VALID_LEGAL_SLUGS.filter((s) => {
    const k = LEGAL_SLUG_MAP[s];
    return k && pages?.[k];
  });

  return {
    workspaceName: ws.name,
    workspaceSlug: ws.slug,
    logoUrl: ws.logo ?? null,
    primaryColor: (ws.primaryColor as string | null) ?? "#18181b",
    websiteUrl: (ws.websiteUrl as string | null) ?? null,
    publishedSlugs,
    hideHarlyBranding: ws.hideHarlyBranding,
  };
}

export async function getLegalPageData(
  workspaceSlug: string,
  pageSlug: string,
): Promise<LegalPageData | null> {
  const pageKey = LEGAL_SLUG_MAP[pageSlug];
  if (!pageKey) return null;

  const [ws] = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      logo: organization.logo,
      legalPages: workspaceSettings.legalPages,
      primaryColor: workspaceSettings.primaryColor,
      websiteUrl: workspaceSettings.websiteUrl,
      hideHarlyBranding: workspaceSettings.hideHarlyBranding,
    })
    .from(organization)
    .innerJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, organization.id),
    )
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);

  if (!ws) return null;

  const pages = withDemoFallback(ws.legalPages as Record<string, string> | null);
  const content = pages?.[pageKey];
  if (!content) return null;

  const publishedSlugs = VALID_LEGAL_SLUGS.filter((s) => {
    const k = LEGAL_SLUG_MAP[s];
    return k && pages?.[k];
  });

  return {
    workspaceName: ws.name,
    workspaceSlug: ws.slug,
    logoUrl: ws.logo ?? null,
    primaryColor: (ws.primaryColor as string | null) ?? "#18181b",
    websiteUrl: (ws.websiteUrl as string | null) ?? null,
    pageTitle: (await getLegalPageTitles())[pageSlug] ?? pageSlug,
    pageSlug,
    content,
    publishedSlugs,
    hideHarlyBranding: ws.hideHarlyBranding,
  };
}
