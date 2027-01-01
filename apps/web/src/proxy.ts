import { NextResponse, type NextRequest } from "next/server";

import { getSessionCookie } from "@harly/auth/cookies";
import { PENDING_SIGN_IN_COOKIES, SIGN_IN_VERIFY_ENDPOINTS } from "@harly/auth/endpoint-policy";

import { reportOnlyPolicy } from "@/lib/csp";
import {
  isNoindexPath,
  isTokenLinkPath,
  NOINDEX_HEADER,
  PROTECTED_PATH_PREFIXES,
  PORTAL_DESTINATION_HEADER,
  REQUEST_PATHNAME_HEADER,
  matchesPathPrefix,
  requiresSession,
  staffSessionPolicy,
  STAFF_OR_PORTAL_PATHS,
  type StaffSessionPolicy,
} from "@/lib/proxy-routes";
import { storableError } from "@/lib/sanitize-error";
import {
  evaluateSessionPolicy,
  SETUP_WAIVER_HEADER,
  type PolicyBlock,
} from "@/server/security/session-policy";

const PORTAL_SESSION_COOKIE = "harly_portal_session";
const SIGN_IN_VERIFY_PATHS = SIGN_IN_VERIFY_ENDPOINTS.map((path) => `/api/auth${path}`);

const SECURITY_EXEMPT_PREFIXES = ["/settings/security", "/account"];

// Portal protected paths , require portal session cookie (no DB needed)
const PORTAL_PROTECTED = ["/portal/dashboard", "/portal/applications", "/portal/jobs", "/portal/profile", "/portal/notifications", "/portal/interviews"];

function isProtected(pathname: string): boolean {
  return PROTECTED_PATH_PREFIXES.some((p) => matchesPathPrefix(pathname, p));
}

function isSecurityExempt(pathname: string): boolean {
  return SECURITY_EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * Server actions POST to the URL of the page that hosts them and carry a
 * `Next-Action` header. The exemptions below exist so a member can *reach* the
 * security pages to fix a missing factor; they must never cover arbitrary
 * actions invoked from those pages.
 */
function isServerActionRequest(request: NextRequest): boolean {
  return request.headers.has("next-action");
}

function isPortalProtected(pathname: string): boolean {
  return PORTAL_PROTECTED.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function publicRedirectUrl(request: NextRequest, pathname: string): URL {
  const configuredOrigin =
    process.env.HARLY_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.BETTER_AUTH_URL;
  return new URL(pathname, configuredOrigin ?? request.nextUrl.origin);
}

// In demo mode the standard auth entry points are replaced by the shared-
// credential `/enter` screen. The career board at `/` is untouched.
const DEMO_REDIRECT_TO_ENTER = ["/login", "/signup", "/forgot-password", "/setup"];

function isMcpPath(pathname: string) {
  return (
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/oauth" ||
    pathname.startsWith("/oauth/") ||
    pathname.startsWith("/.well-known/oauth-") ||
    pathname === "/.well-known/openid-configuration"
  );
}

/**
 * Continue to the route, telling it which path is rendering (the career
 * site's language is chosen per path in i18n/request.ts). A client-sent value
 * of any of these headers is always replaced.
 */
function passThrough(request: NextRequest, waiveSetup = false): NextResponse {
  const headers = new Headers(request.headers);
  if (waiveSetup) headers.set(SETUP_WAIVER_HEADER, "1");
  else headers.delete(SETUP_WAIVER_HEADER);
  headers.set(REQUEST_PATHNAME_HEADER, request.nextUrl.pathname);
  headers.set(PORTAL_DESTINATION_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export async function proxy(request: NextRequest) {
  const response = await route(request);
  if (isNoindexPath(request.nextUrl.pathname)) {
    response.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  }
  const { pathname } = request.nextUrl;
  response.headers.set(
    "Content-Security-Policy-Report-Only",
    reportOnlyPolicy(
      matchesPathPrefix(pathname, "/portal") ? "portal" : isProtected(pathname) ? "dashboard" : "public",
      process.env,
    ),
  );
  if (isTokenLinkPath(request.nextUrl.pathname)) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "no-store");
  }
  return response;
}

async function route(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  // ── Demo mode: funnel the normal auth pages to the shared /enter screen ──
  // Whole-instance behavior (this is a dedicated demo VPS). `/` (the board),
  // `/enter`, and `/api/*` are left alone so entry + APIs keep working.
  if (
    process.env.DEMO_MODE === "true" &&
    DEMO_REDIRECT_TO_ENTER.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return NextResponse.redirect(publicRedirectUrl(request, "/enter"));
  }

  // ── Demo mode: no MCP server, OAuth endpoints or discovery documents ────
  // Sandboxes are throwaway and shared publicly, so AI agents never connect.
  if (process.env.DEMO_MODE === "true" && isMcpPath(pathname)) {
    return new NextResponse(null, { status: 404 });
  }

  // ── Candidate portal protected routes (cookie-only, no DB) ──────────────
  if (isPortalProtected(pathname)) {
    const token = request.cookies.get(PORTAL_SESSION_COOKIE)?.value;
    if (!token) {
      const loginUrl = publicRedirectUrl(request, "/portal/login");
      loginUrl.searchParams.set("next", pathname + request.nextUrl.search);
      return NextResponse.redirect(loginUrl);
    }
    return passThrough(request);
  }
  // ────────────────────────────────────────────────────────────────────────

  // ── Route handlers that act with the staff session ──────────────────────
  // Decided by the route, not by who else is signed in: a portal session or an
  // API key on the same request changes nothing, except on the routes that
  // serve both and check each side themselves. Whether there is a session is
  // never guessed from the cookie names here: two parsers can disagree about a
  // repeated cookie, so only the lookup the route itself uses decides.
  const apiPolicy = staffSessionPolicy(pathname);
  const portalMayServe =
    STAFF_OR_PORTAL_PATHS.includes(pathname) && request.cookies.has(PORTAL_SESSION_COOKIE);
  // A sign-in waiting for its code is not judged by a session the browser still
  // holds: the auth endpoint checks the attempt and drops that session.
  const finishingSignIn =
    SIGN_IN_VERIFY_PATHS.includes(pathname) &&
    PENDING_SIGN_IN_COOKIES.some((name) => request.cookies.has(name));
  if (apiPolicy !== "none" && !portalMayServe && !finishingSignIn) {
    const refusal = await refuseStaffRequest(request, apiPolicy);
    if (refusal) return refusal;
  }

  if (!requiresSession(pathname)) {
    return passThrough(request);
  }

  const sessionCookie = getSessionCookie(request);

  if (!sessionCookie) {
    return NextResponse.redirect(publicRedirectUrl(request, "/login"));
  }

  // Workspace security enforcement for protected paths. The IP allowlist,
  // email-domain and session-risk checks always apply; only the "set up a
  // factor / change password first" redirects are waived for reading the
  // security pages themselves, never for server actions or form posts.
  if (isProtected(pathname)) {
    const waiveSetup =
      isSecurityExempt(pathname) &&
      !isServerActionRequest(request) &&
      (request.method === "GET" || request.method === "HEAD");
    const { auth } = await import("@harly/auth");
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session?.user) {
      const loginUrl = publicRedirectUrl(request, "/login");
      loginUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(loginUrl);
    }

    try {
      const blocked = await evaluatePolicy(request, session, waiveSetup);
      if (blocked?.gate) {
        return NextResponse.redirect(publicRedirectUrl(request, blocked.gate));
      }
      if (blocked?.code === "session_ended") {
        return endSession(request, NextResponse.redirect(publicRedirectUrl(request, "/login")));
      }
      if (blocked) {
        return new NextResponse(blocked.message, { status: 403, headers: securityEventHeaders(blocked) });
      }
    } catch (error) {
      logPolicyFailure(error);
      return new NextResponse("Service temporarily unavailable. Please retry shortly.", {
        status: 503,
        headers: { "retry-after": "5" },
      });
    }
    return passThrough(request, waiveSetup);
  }

  return passThrough(request);
}

type StaffSession = {
  user: { id: string; email: string };
  session: { id: string; activeOrganizationId?: string | null };
};

function evaluatePolicy(
  request: NextRequest,
  session: StaffSession,
  waiveSetup: boolean,
  everyWorkspace = false,
) {
  return evaluateSessionPolicy({
    userId: session.user.id,
    email: session.user.email,
    sessionId: session.session.id,
    activeOrganizationId: session.session.activeOrganizationId,
    headers: request.headers,
    waiveSetup,
    everyWorkspace,
  });
}

/**
 * JSON and file requests are refused with a code instead of redirected. Without
 * a valid session the route answers as it always has. A long response (the
 * realtime stream, an AI reply) is judged when it starts; a policy change
 * applies to the next request or reconnection.
 */
async function refuseStaffRequest(
  request: NextRequest,
  policy: Exclude<StaffSessionPolicy, "none">,
): Promise<NextResponse | null> {
  try {
    const { auth } = await import("@harly/auth");
    const session = await auth.api.getSession({
      headers: request.headers,
      // The route refreshes the session and is the one that can set the cookie.
      query: { disableRefresh: true },
    });
    if (!session?.user) return null;
    const blocked = await evaluatePolicy(
      request,
      session,
      policy === "setup",
      policy === "every-workspace",
    );
    if (!blocked) return null;
    const response = NextResponse.json(
      { error: blocked.message, code: blocked.code },
      {
        status: blocked.code === "session_ended" ? 401 : 403,
        headers: { "cache-control": "no-store", ...securityEventHeaders(blocked) },
      },
    );
    return blocked.code === "session_ended" ? endSession(request, response) : response;
  } catch (error) {
    logPolicyFailure(error);
    return NextResponse.json(
      { error: "Service temporarily unavailable. Please retry shortly.", code: "policy_unavailable" },
      { status: 503, headers: { "retry-after": "5" } },
    );
  }
}

function securityEventHeaders(blocked: PolicyBlock): Record<string, string> {
  return blocked.code === "session_suspicious"
    ? { "x-harly-security-event": "reauthentication-required" }
    : {};
}

/** Drop the cookies of a session that no longer exists, or sign-in would loop. */
function endSession(request: NextRequest, response: NextResponse): NextResponse {
  for (const { name } of request.cookies.getAll()) {
    if (/^(__Secure-)?better-auth\.session_(token|data)/.test(name)) {
      response.cookies.set(name, "", { maxAge: 0, path: "/", secure: name.startsWith("__Secure-") });
    }
  }
  return response;
}

// Fail closed: when the policy lookup errors we cannot tell whether an IP
// allowlist, domain restriction, forced 2FA or password change applies, so
// serving the request would silently bypass those policies. The server logger
// cannot be loaded here, so keep to a line without values.
function logPolicyFailure(error: unknown) {
  console.error("[proxy] workspace security policy lookup failed:", storableError(error, "unknown error"));
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
    // A route parameter can end like an image name.
    "/api/:path*",
    // Server actions and the headers this proxy owns are handled on any path.
    { source: "/:path*", has: [{ type: "header", key: "next-action" }] },
    { source: "/:path*", has: [{ type: "header", key: "x-harly-setup-waiver" }] },
  ],
};
