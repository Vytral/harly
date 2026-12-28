/**
 * How proxy.ts treats a request path: which paths need a staff session, which
 * get the workspace security policy, and which must never be indexed. Pure so
 * it is unit-tested and walked against the app directory (proxy-routes.test.ts).
 */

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
