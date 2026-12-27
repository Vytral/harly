import { NextResponse, type NextRequest } from "next/server";

import { getSessionCookie } from "@harly/auth/cookies";

import {
  isNoindexPath,
  isTokenLinkPath,
  NOINDEX_HEADER,
  PROTECTED_PATH_PREFIXES,
  PORTAL_DESTINATION_HEADER,
  REQUEST_PATHNAME_HEADER,
  matchesPathPrefix,
  requiresSession,
} from "@/lib/proxy-routes";
import { storableError } from "@/lib/sanitize-error";
import { mustSetUp2fa } from "@/lib/two-factor";
import { detectSuspiciousSession, getTrustedClientIp, isEmailDomainAllowed, isIpAllowed } from "@/server/security/policy";

const PORTAL_SESSION_COOKIE = "harly_portal_session";

const SECURITY_EXEMPT_PREFIXES = ["/settings/security", "/account", "/api"];
// Reachable while a forced password change is pending, so the member can
// actually complete it (and sign out) without bouncing back here.
const CHANGE_PASSWORD_EXEMPT = ["/change-password", "/api", "/setup-2fa"];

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
 * of either header is always replaced.
 */
function passThrough(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATHNAME_HEADER, request.nextUrl.pathname);
  headers.set(PORTAL_DESTINATION_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export async function proxy(request: NextRequest) {
  const response = await route(request);
  if (isNoindexPath(request.nextUrl.pathname)) {
    response.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  }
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

  if (!requiresSession(pathname)) {
    return passThrough(request);
  }

  const sessionCookie = getSessionCookie(request);

  if (!sessionCookie) {
    return NextResponse.redirect(publicRedirectUrl(request, "/login"));
  }

  // Workspace security enforcement for protected paths. The IP allowlist,
  // email-domain and session-risk checks always apply; only the "set up a
  // factor / change password first" redirects are waived for the security
  // pages themselves, and never for server actions.
  if (isProtected(pathname)) {
    const skipSetupGates =
      isSecurityExempt(pathname) && !isServerActionRequest(request);
    const { auth } = await import("@harly/auth");
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session?.user) {
      const loginUrl = publicRedirectUrl(request, "/login");
      loginUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(loginUrl);
    }

    try {
      const { db, workspaceSettings } = await import("@harly/db");
      const { and, eq } = await import("drizzle-orm");

      const { member: authMembers, user: userTable, passkeys, session: authSessions } = await import("@harly/db");

      // Resolve org: activeOrganizationId → first membership (same as workspace/context.ts)
      const activeOrgId = (session.session as Record<string, unknown>).activeOrganizationId as string | undefined;
      let orgId = activeOrgId;
      if (!orgId) {
        const [firstMember] = await db
          .select({ orgId: authMembers.organizationId })
          .from(authMembers)
          .where(eq(authMembers.userId, session.user.id))
          .limit(1);
        orgId = firstMember?.orgId;
      }

      if (orgId) {
        const [[wsRow], [memberRow], [userRow], [existingPasskey], [sessionMeta]] = await Promise.all([
          db
            .select({
              require2fa: workspaceSettings.require2fa,
              ipAllowlist: workspaceSettings.securityIpAllowlist,
              allowedDomains: workspaceSettings.securityAllowedDomains,
              requirePasskey: workspaceSettings.securityRequirePasskey,
              riskDetectionEnabled: workspaceSettings.securityRiskDetectionEnabled,
            })
            .from(workspaceSettings)
            .where(eq(workspaceSettings.organizationId, orgId))
            .limit(1),
          db
            .select({ role: authMembers.role })
            .from(authMembers)
            .where(
              and(
                eq(authMembers.userId, session.user.id),
                eq(authMembers.organizationId, orgId),
              ),
            )
            .limit(1),
          db
            .select({
              twoFactorEnabled: userTable.twoFactorEnabled,
              mustChangePassword: userTable.mustChangePassword,
            })
            .from(userTable)
            .where(eq(userTable.id, session.user.id))
            .limit(1),
          db
            .select({ id: passkeys.id })
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id))
            .limit(1),
          db
            .select({ ipAddress: authSessions.ipAddress, userAgent: authSessions.userAgent })
            .from(authSessions)
            .where(eq(authSessions.id, session.session.id))
            .limit(1),
        ]);

        const requestIp = getTrustedClientIp(request);
        const ipAllowlist = Array.isArray(wsRow?.ipAllowlist) ? wsRow.ipAllowlist as string[] : [];
        if (!isIpAllowed(requestIp, ipAllowlist)) {
          return new NextResponse("Workspace access is restricted by IP policy.", { status: 403 });
        }
        const allowedDomains = Array.isArray(wsRow?.allowedDomains) ? wsRow.allowedDomains as string[] : [];
        if (!isEmailDomainAllowed(session.user.email, allowedDomains)) {
          return new NextResponse("Your email domain is not allowed for this workspace.", { status: 403 });
        }
        if (
          // Same default as the schema and the settings UI (enabled).
          (wsRow?.riskDetectionEnabled ?? true) &&
          detectSuspiciousSession({
            previousIp: sessionMeta?.ipAddress,
            currentIp: requestIp,
            previousUserAgent: sessionMeta?.userAgent,
            currentUserAgent: request.headers.get("user-agent"),
          })
        ) {
          await db.delete(authSessions).where(eq(authSessions.id, session.session.id));
          return new NextResponse("Suspicious session activity detected. Please sign in again.", {
            status: 403,
            headers: { "x-harly-security-event": "reauthentication-required" },
          });
        }

        // A forced password change takes priority over the 2FA gate: the member
        // must replace the owner-set temporary password before anything else.
        if (
          !skipSetupGates &&
          userRow?.mustChangePassword &&
          !CHANGE_PASSWORD_EXEMPT.some((p) => pathname.startsWith(p))
        ) {
          return NextResponse.redirect(
            publicRedirectUrl(request, "/change-password"),
          );
        }

        // A passkey is a valid second factor too, not just TOTP.
        if (
          !skipSetupGates &&
          mustSetUp2fa({
            workspaceRequires2fa: wsRow?.require2fa ?? false,
            userHas2fa: Boolean(userRow?.twoFactorEnabled) || Boolean(existingPasskey),
            roleKey: memberRow?.role,
          })
        ) {
          return NextResponse.redirect(publicRedirectUrl(request, "/setup-2fa"));
        }

        if (!skipSetupGates && wsRow?.requirePasskey && !existingPasskey) {
          return NextResponse.redirect(publicRedirectUrl(request, "/setup-2fa"));
        }
      }
    } catch (error) {
      // Fail closed: when the policy lookup errors we cannot tell whether an
      // IP allowlist, domain restriction, forced 2FA or password change
      // applies, so serving the page would silently bypass those policies.
      // The server logger cannot be loaded here, so keep to a line without values.
      console.error("[proxy] workspace security policy lookup failed:", storableError(error, "unknown error"));
      return new NextResponse("Service temporarily unavailable. Please retry shortly.", {
        status: 503,
        headers: { "retry-after": "5" },
      });
    }
  }

  return passThrough(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
