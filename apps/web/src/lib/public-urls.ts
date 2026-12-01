import "server-only";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { permanentRedirect } from "next/navigation";

import { getHarlyPublicOrigin } from "@/lib/public-origin";
import {
  boardBasePath,
  publicBoardLinks,
  publicBoardPath,
  publicJobPath,
  rootBoardRedirectPath,
  type PublicBoardBase,
  type PublicBoardLinks,
} from "@/lib/public-board-urls";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

/**
 * Canonical public URLs for a workspace's career site. The workspace served
 * at the site root (`getPublicWorkspace`) gets `/`, `/jobs/<slug>` and
 * `/apply/<slug>`; every other workspace keeps `/board/<slug>/...`. Never
 * build a `/board/...` URL by hand: use these.
 */
export async function getPublicBoardBase(workspaceSlug: string): Promise<PublicBoardBase> {
  return boardBasePath(workspaceSlug, await getPublicWorkspaceSlug());
}

/** Absolute board, job and apply URLs on the configured public origin (HARLY_URL). */
export async function getPublicBoardLinks(
  workspaceSlug: string,
  origin: string = getHarlyPublicOrigin(),
): Promise<PublicBoardLinks> {
  return publicBoardLinks(await getPublicBoardBase(workspaceSlug), origin);
}

/**
 * `/board/<root-workspace-slug>/...` answers a permanent redirect to the same
 * page at the site root, so old links and search results move to the
 * canonical URL. Other workspaces render as before. Call it first in every
 * `/board/[workspaceSlug]` page; `rest` is the path after the slug.
 */
export async function redirectRootWorkspaceBoard(
  workspaceSlug: string,
  rest: readonly string[],
  searchParams?: Record<string, string | string[] | undefined>,
): Promise<void> {
  const rootSlug = await getPublicWorkspaceSlug();
  if (rootSlug && workspaceSlug === rootSlug) {
    permanentRedirect(rootBoardRedirectPath(rest, searchParams) as Route);
  }
}

/**
 * Refresh a workspace's public pages after a change. Both URL forms are
 * revalidated (the site root and `/board/<slug>`) because which one is
 * canonical depends on whether the workspace is the one served at the root.
 */
export function revalidatePublicBoard(workspaceSlug: string, jobSlugs: readonly string[] = []) {
  for (const base of ["", `/board/${workspaceSlug}`]) {
    revalidatePath(publicBoardPath(base));
    for (const jobSlug of jobSlugs) revalidatePath(publicJobPath(base, jobSlug));
  }
  revalidatePath("/sitemap.xml");
}
