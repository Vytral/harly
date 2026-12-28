import { isDemoMode } from "@harly/config";
import { NextResponse, type NextRequest } from "next/server";

import { db, workspaceSettings } from "@harly/db";
import { eq, sql } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { clearAccountCache } from "@/lib/calendar/accounts";
import { readMemberCalendarsOnConnect } from "@/lib/calendar/writer";
import { createLogger } from "@/lib/logger";
import { getWorkspaceOutlookCredentials } from "@/lib/outlook/config";
import { getMe } from "@/lib/outlook/client";
import { sealOutlookAccessToken } from "@/lib/outlook/token-envelope";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { auditIntegration } from "@/features/integrations/audit";
import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { verifyAndConsumeOauthStateNonce } from "@/server/oauth-state";

const log = createLogger("api-outlook-callback");

export const runtime = "nodejs";

/**
 * GET /api/integrations/outlook/callback?code=...&state=...
 *
 * Microsoft redirects here after the user approves OAuth consent.
 * 1. Verify + redeem the server-side nonce (single-use, TTL, actor-bound)
 * 2. Exchange code for tokens
 * 3. Fetch user profile
 * 4. Encrypt + store tokens in workspace_settings
 * 5. Redirect to settings
 */
export async function GET(req: NextRequest) {
  if (isDemoMode()) {
    return NextResponse.json({ error: "This action is disabled in the demo." }, { status: 403 });
  }
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return redirectWithError("Unauthorized. Please log in first.");
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const error = req.nextUrl.searchParams.get("error");

  if (error) {
    return redirectWithError("Microsoft did not grant access. Please try again.");
  }

  if (!code || !state) {
    return redirectWithError("Missing code or state from Microsoft.");
  }

  // Verify + redeem the server-side nonce: single-use, TTL-scoped, bound to the
  // user + workspace that started the install. Closes replay/escalation.
  const workspaceId = session.session.activeOrganizationId;
  if (!workspaceId) {
    return redirectWithError("No workspace available for this account.");
  }
  // Same permission as the install route, checked before the single-use nonce
  // is spent so a user without it cannot burn a pending install.
  try {
    await requirePermission("integrations:manage");
  } catch {
    return redirectWithError("You do not have permission to manage integrations.");
  }

  const nonceCheck = await verifyAndConsumeOauthStateNonce({
    state,
    userId: session.user.id,
    workspaceId,
    provider: "outlook",
  });
  if (!nonceCheck.ok) {
    return redirectWithError(`${nonceCheck.error} Please try again.`);
  }

  const wsId = nonceCheck.workspaceId;

  // Load credentials from workspace DB row (or env fallback)
  const credentials = await getWorkspaceOutlookCredentials(wsId);
  if (!credentials) {
    return redirectWithError(
      "Microsoft credentials not found for this workspace.",
    );
  }

  const appUrl = getHarlyPublicOrigin();
  const redirectUri = `${appUrl}/api/integrations/outlook/callback`;

  // Exchange code for tokens
  const tokenRes = await fetch(
    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        scope: "Calendars.ReadWrite Mail.Send offline_access User.Read OnlineMeetings.ReadWrite",
      }),
    },
  );

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokenData.access_token || !tokenData.refresh_token) {
    return redirectWithError(
      `Token exchange failed: ${tokenData.error ?? "unknown"} , ${tokenData.error_description ?? ""}`,
    );
  }

  // Fetch user profile for display
  let accountEmail: string | null = null;
  try {
    const user = await getMe(tokenData.access_token);
    // Personal accounts have no `mail`; their sign-in name is the address.
    accountEmail =
      user.mail ?? (user.userPrincipalName?.includes("@") ? user.userPrincipalName : null);
  } catch (err) {
    log.error(err, "Failed to fetch Outlook user profile");
  }

  // Encrypt and store tokens
  const accessExpiresAt =
    typeof tokenData.expires_in === "number"
      ? new Date(Date.now() + tokenData.expires_in * 1000)
      : null;
  const encryptedAccess = encryptSecret(
    sealOutlookAccessToken(tokenData.access_token, accessExpiresAt),
  );
  const encryptedRefresh = encryptSecret(tokenData.refresh_token);

  // Signing in again to the same account keeps the choice of writing events there.
  const [before] = await db
    .select({ email: workspaceSettings.outlookAccountEmail })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, wsId));

  const set: Partial<typeof workspaceSettings.$inferInsert> = {
    outlookEnabled: true,
    outlookAccountEmail: accountEmail,
    outlookAccessTokenCiphertext: encryptedAccess.ciphertext,
    outlookAccessTokenIv: encryptedAccess.iv,
    outlookAccessTokenTag: encryptedAccess.tag,
    outlookRefreshTokenCiphertext: encryptedRefresh.ciphertext,
    outlookRefreshTokenIv: encryptedRefresh.iv,
    outlookRefreshTokenTag: encryptedRefresh.tag,
    outlookEvents: [
      "interview.scheduled",
      "interview.canceled",
      "interview.rescheduled",
    ],
    updatedAt: new Date(),
  };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: wsId, ...set, readMemberCalendars: true })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: {
        ...set,
        readMemberCalendars: readMemberCalendarsOnConnect(),
        ...(before && before.email !== accountEmail
          ? { calendarWriter: sql`nullif(${workspaceSettings.calendarWriter}, 'outlook_calendar')` }
          : {}),
      },
    });
  await recordIntegrationSuccess(wsId, "outlook");
  await clearAccountCache(wsId, "outlook");
  await auditIntegration({ organization: { id: wsId }, user: session.user }, "outlook", "connected");

  return NextResponse.redirect(
    `${appUrl}/settings/integrations?outlook=connected`,
  );
}

function redirectWithError(msg: string) {
  const appUrl = getHarlyPublicOrigin();
  const url = new URL(`${appUrl}/settings/integrations`);
  url.searchParams.set("outlook_error", msg);
  return NextResponse.redirect(url.toString());
}
