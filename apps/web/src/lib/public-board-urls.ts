/**
 * Public career-site URLs, client-safe (no database, no server-only imports).
 *
 * One host serves the whole app. The workspace that `getPublicWorkspace()`
 * resolves owns the site root: its board is `/`, its jobs `/jobs/<slug>` and
 * its apply forms `/apply/<slug>`. Every other workspace keeps its board under
 * `/board/<workspace-slug>`. The "board base" is the path prefix that encodes
 * that choice: `""` for the root workspace, `/board/<slug>` otherwise.
 *
 * Servers resolve the base with `getPublicBoardBase` (lib/public-urls.ts);
 * client components receive it as a prop and build links with these helpers.
 */

export type PublicBoardBase = string;

/** Board path prefix of a workspace: `""` at the site root, `/board/<slug>` otherwise. */
export function boardBasePath(
  workspaceSlug: string,
  rootWorkspaceSlug: string | null | undefined,
): PublicBoardBase {
  return rootWorkspaceSlug && workspaceSlug === rootWorkspaceSlug
    ? ""
    : `/board/${workspaceSlug}`;
}

/** The board page itself. The root board is `/`, never an empty path. */
export function publicBoardPath(base: PublicBoardBase): string {
  return base || "/";
}

export function publicJobPath(base: PublicBoardBase, jobSlug: string): string {
  return `${base}/jobs/${jobSlug}`;
}

export function publicApplyPath(base: PublicBoardBase, jobSlug: string): string {
  return `${base}/apply/${jobSlug}`;
}

export function publicLegalPath(base: PublicBoardBase): string {
  return `${base}/legal`;
}

export type PublicBoardLinks = {
  /** `""` for the root workspace, `/board/<slug>` otherwise. */
  base: PublicBoardBase;
  boardUrl: string;
  jobUrl: (jobSlug: string) => string;
  applyUrl: (jobSlug: string) => string;
};

/** Absolute canonical URLs for one workspace board, from its base and the public origin. */
export function publicBoardLinks(base: PublicBoardBase, origin: string): PublicBoardLinks {
  const root = origin.replace(/\/$/, "");
  return {
    base,
    boardUrl: `${root}${publicBoardPath(base)}`,
    jobUrl: (jobSlug) => `${root}${publicJobPath(base, jobSlug)}`,
    applyUrl: (jobSlug) => `${root}${publicApplyPath(base, jobSlug)}`,
  };
}

/** `?a=1&b=2` from Next's page `searchParams`, or `""` when there are none. */
export function toQueryString(
  searchParams: Record<string, string | string[] | undefined> | undefined,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

/**
 * Where `/board/<root-workspace-slug>/<rest>` lives now: `/<rest>` with the
 * query string kept (preview flags, utm tags). `rest` holds the decoded path
 * segments after the workspace slug.
 */
export function rootBoardRedirectPath(
  rest: readonly string[],
  searchParams?: Record<string, string | string[] | undefined>,
): string {
  const path = rest.length ? `/${rest.map(encodeURIComponent).join("/")}` : "/";
  return `${path}${toQueryString(searchParams)}`;
}

/**
 * Query flag staff links add to open the root board while signed in. Without
 * it `/` sends a signed-in member to the app; with it they see the public page.
 */
export const BOARD_PREVIEW_PARAM = "preview";

/** The board link staff open from the app: the canonical path, plus the preview flag at the root. */
export function staffBoardPreviewHref(base: PublicBoardBase): string {
  return base ? base : `/?${BOARD_PREVIEW_PARAM}=1`;
}

/** Which workspace's career site a request path belongs to, if any. */
export type CareerSitePath = { kind: "root" } | { kind: "board"; workspaceSlug: string };

const ROOT_CAREER_PREFIXES = ["/jobs", "/apply", "/legal"];

/**
 * Classify a request path: the site root and `/jobs`, `/apply`, `/legal` pages
 * belong to the workspace served at the root; `/board/<slug>/...` to that
 * workspace; anything else (the app, the portal, the API) to no career site.
 */
export function careerSiteForPath(pathname: string | null | undefined): CareerSitePath | null {
  if (!pathname) return null;
  if (pathname === "/") return { kind: "root" };
  if (ROOT_CAREER_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return { kind: "root" };
  }
  const board = /^\/board\/([^/]+)(?:\/|$)/.exec(pathname);
  if (board?.[1]) {
    try {
      return { kind: "board", workspaceSlug: decodeURIComponent(board[1]) };
    } catch {
      return null;
    }
  }
  return null;
}
