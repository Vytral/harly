/**
 * How proxy.ts treats a request path: which paths need a staff session, which
 * get the workspace security policy, and which must never be indexed. Pure so
 * it is unit-tested and walked against the app directory (proxy-routes.test.ts).
 */

import { authEndpointPolicy } from "@harly/auth/endpoint-policy";

import { isPrivateResumeStorageKey, isPublicUploadStorageKey } from "./upload-access";

/**
 * Paths that skip the session check even though they sit under a prefix that
 * requires one (mostly `/api/*` routes that authenticate in the route), plus
 * the public pages that existed before pass-through became the default.
 */
export const PUBLIC_PATHS = [
  "/",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/setup",
  // Demo mode entry screen + its sign-in action (no-op when DEMO_MODE unset).
  "/enter",
  "/api/demo",
  "/api/auth",
  // Passkey login starts from the anonymous login form (register and
  // authenticate verify the session in-route, so they stay gated).
  "/api/passkey/login",
  "/api/health",
  "/api/metrics",
  // SSE authenticates in the route so unauthenticated EventSource clients get
  // a 401 response instead of a redirect to an HTML login page.
  "/api/realtime",
  "/api/setup",
  "/api/webhooks",
  "/api/public",
  "/api/v1",
  // SCIM authenticates with its workspace-scoped bearer token in the route;
  // never redirect an IdP to the browser login page.
  "/api/scim",
  // MCP endpoint: bearer-token auth in the route, answers 401 with a
  // resource_metadata challenge instead of redirecting to /login.
  "/mcp",
  "/api/cron",
  // The host updater authenticates with its own bearer token in the route.
  "/api/updater",
  "/embed",
  "/api/applications/resume/presign",
  "/api/storage/presign",
  "/api/storage/upload",
  "/jobs",
  "/apply",
  "/board",
  // Workspace legal pages (privacy, terms, cookies…) linked from every
  // public footer. The board-scoped variant is covered by "/board".
  "/legal",
  // Invite-link landing: renders a "Sign in to join" CTA for anonymous
  // visitors, so the proxy must let them through (page handles !session).
  "/join",
  "/invite",
  // Portal public routes , pages enforce isPortalEnabled themselves
  "/portal",
  "/api/portal",
  "/setup-2fa",
  "/sign",
  "/api/native-sign",
  "/api/pdfjs",
  // MCP OAuth: discovery documents and the token/register endpoints are called
  // by AI clients without a session; /oauth/consent checks the session itself.
  "/.well-known",
  "/oauth",
  // Candidate links that carry their own token; the page checks it.
  "/schedule",
  "/c",
  "/preview",
  "/job-alerts",
];

/**
 * The staff app. An anonymous visitor here is sent to /login; anywhere else
 * (the career site, an old link, a typo, /robots.txt, /sitemap.xml) the
 * request passes through so Next renders the page or its 404. Derived from the
 * app route groups `(dashboard)`, `(fullscreen)` and `(onboarding)` plus the
 * top-level staff pages; `proxy-routes.test.ts` walks `src/app` and fails when
 * a staff route is not covered. Every staff page also runs its own permission
 * guard, so this is the first line, not the only one.
 */
export const STAFF_PATH_PREFIXES = [
  "/dashboard",
  "/settings",
  "/account",
  "/people",
  "/onboarding",
  "/admin",
  "/change-password",
  "/no-workspace",
] as const;

/**
 * Server endpoints answer only with a session unless PUBLIC_PATHS lists them
 * (those authenticate in the route). Kept deny-by-default: a new API route is
 * never reachable anonymously by accident. `/uploads` authorizes per file in
 * the route, but stays behind the session check as before (public images are
 * excluded from the matcher below and never reach the proxy).
 */
export const SESSION_REQUIRED_PREFIXES = [...STAFF_PATH_PREFIXES, "/api", "/uploads"] as const;

/**
 * Sign-in, account and private pages search engines must drop. They also carry
 * `robots: noindex` metadata, but the header covers redirects and non-HTML
 * answers too, so URLs indexed before the fix fall out after a recrawl.
 */
export const NOINDEX_PATH_PREFIXES = [
  ...STAFF_PATH_PREFIXES,
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/setup",
  "/setup-2fa",
  "/enter",
  "/invite",
  "/join",
  "/oauth",
  "/portal",
  "/sign",
  "/schedule",
  "/c",
  "/preview",
  "/job-alerts",
] as const;

/**
 * Pages whose address is the credential: the URL must not leave in a Referer
 * header, and the response must not be kept by any cache.
 */
export const TOKEN_LINK_PATH_PREFIXES = ["/schedule", "/c", "/portal/email-change", "/preview", "/job-alerts"] as const;

/**
 * Every path under which a link carries its own credential: those above and the
 * other token routes. A link under one of them is removed from anything handed
 * over; `access-export.test.ts` fails for a token route missing here.
 */
export const CREDENTIAL_PATH_PREFIXES = [
  ...TOKEN_LINK_PATH_PREFIXES,
  "/join",
  "/invite",
  "/sign",
  "/api/native-sign",
  "/reset-password",
  "/api/webhooks/automations",
] as const;

export function isTokenLinkPath(pathname: string): boolean {
  return TOKEN_LINK_PATH_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix));
}

export const NOINDEX_HEADER = "noindex, nofollow";

// Security policy (IP allowlist, email domain, session risk, forced 2FA and
// password change) for the staff areas that hold workspace data.
export const PROTECTED_PATH_PREFIXES: readonly string[] = ["/dashboard", "/settings", "/account", "/people"];

/**
 * API routes that never act with the staff session: each authenticates its own
 * way (API key, portal session, signed link, provider signature, cron secret)
 * or is sign-in, health or public. The workspace security policy skips them.
 */
const NO_STAFF_SESSION_PREFIXES = [
  "/api/auth",
  "/api/cron",
  "/api/demo",
  "/api/health/live",
  "/api/health/ready",
  "/api/integrations/docuseal/webhook",
  "/api/metrics",
  "/api/native-sign",
  "/api/passkey/login",
  "/api/pdfjs",
  "/api/portal",
  "/api/public",
  "/api/scim",
  "/api/setup",
  "/api/storage/upload",
  "/api/updater",
  "/api/v1",
  "/api/webhooks",
  "/api/workspaces/check-slug",
];

/** The same, for exact paths whose children do use the staff session. */
const NO_STAFF_SESSION_PATHS = ["/api/health", "/api/storage/image"];

/**
 * Passkey enrolment and confirmation: a member who still has to set up a factor
 * needs them, so only the IP, domain and session rules apply.
 */
const SETUP_PATHS = ["/api/passkey/register", "/api/passkey/authenticate"];

/**
 * Routes that serve either the staff or the candidate portal. With a portal
 * cookie present the route decides: its staff side asks for the workspace,
 * which applies the policy, and its portal side serves only that candidate.
 */
export const STAFF_OR_PORTAL_PATHS = ["/api/storage/file"];

/**
 * Route handlers that live among the staff pages and answer with data or a
 * file, so they are refused like the ones under `/api`, not redirected.
 */
const STAFF_HANDLERS_AMONG_PAGES = [
  /^\/dashboard\/candidates\/import\/[^/]+\/results\.csv$/,
  /^\/dashboard\/review\/card$/,
];

/**
 * How the workspace security policy applies to a route handler requested with a
 * staff session cookie. Deny by default: an API route nobody listed gets the
 * full policy. Pages are handled through PROTECTED_PATH_PREFIXES.
 * "every-workspace": workspace administration names its workspace in the
 * request, so no membership may be refused.
 */
export type StaffSessionPolicy = "full" | "setup" | "every-workspace" | "none";

export function staffSessionPolicy(pathname: string): StaffSessionPolicy {
  if (matchesPathPrefix(pathname, "/uploads")) {
    return isPublicUpload(pathname) ? "none" : "full";
  }
  if (STAFF_HANDLERS_AMONG_PAGES.some((pattern) => pattern.test(pathname))) return "full";
  // Approving an AI client acts with the staff session.
  if (pathname === "/oauth/consent/decision") return "full";
  if (!matchesPathPrefix(pathname, "/api")) return "none";

  // Better Auth serves sign-in and sign-out here, and also account and
  // workspace administration.
  if (pathname.startsWith("/api/auth/")) {
    const policy = authEndpointPolicy(pathname.slice("/api/auth".length));
    if (policy !== "none") return policy;
  }

  if (NO_STAFF_SESSION_PATHS.includes(pathname)) return "none";
  if (NO_STAFF_SESSION_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix))) return "none";
  return SETUP_PATHS.includes(pathname) ? "setup" : "full";
}

/** Workspace images and logos are served to anyone; no session is involved. */
function isPublicUpload(pathname: string): boolean {
  let key: string;
  try {
    key = decodeURIComponent(pathname.slice("/uploads/".length));
  } catch {
    return false;
  }
  return isPublicUploadStorageKey(key) && !isPrivateResumeStorageKey(key);
}

/** `/a` matches `/a` and `/a/b`, never `/ab`. */
export function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Whether an anonymous request to this path is sent to the staff login. */
export function requiresSession(pathname: string): boolean {
  if (PUBLIC_PATHS.some((path) => matchesPathPrefix(pathname, path))) return false;
  return SESSION_REQUIRED_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix));
}

/** Whether responses for this path carry `X-Robots-Tag: noindex, nofollow`. */
export function isNoindexPath(pathname: string): boolean {
  return NOINDEX_PATH_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix));
}

/**
 * Request header the proxy sets to the request's path, so server code that
 * has no route params (the next-intl request config) can tell which page is
 * rendering. Always overwritten: a client cannot supply its own value.
 */
export const REQUEST_PATHNAME_HEADER = "x-harly-pathname";

/** Request header with the requested path and query, so a portal page can
 * return the candidate there after sign-in. Set by the proxy. */
export const PORTAL_DESTINATION_HEADER = "x-harly-portal-destination";
