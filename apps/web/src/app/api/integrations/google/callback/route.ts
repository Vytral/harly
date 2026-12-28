import { isDemoMode } from "@harly/config";
import { NextResponse, type NextRequest } from "next/server";

import { db, workspaceSettings } from "@harly/db";

import { auth } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { createOAuth2Client } from "@/lib/gcal/config";
import { clearAccountCache } from "@/lib/calendar/accounts";
import { readMemberCalendarsOnConnect } from "@/lib/calendar/writer";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { auditIntegration } from "@/features/integrations/audit";
import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import {
  verifyAndConsumeOauthStateNonce,
} from "@/server/oauth-state";

const log = createLogger("api-google-callback");

export const runtime = "nodejs";

/**
 * GET /api/integrations/google/callback?code=...&state=...
 *
 * Google redirects here after consent. We exchange the code for tokens,
 * encrypt the refresh token, fetch the user's email, and store everything.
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
    return redirectWithError("Google did not grant access. Please try again.");
  }

  if (!code || !state) {
    return redirectWithError("Missing code or state from Google.");
  }

  // Verify the server-side nonce: single-use, TTL-scoped, bound to the user +
  // workspace that started the install. This replaces the old CSRF-only state
  // check and closes replay/escalation on the integration OAuth flow.
  const actor = session.session;
  const userId = session.user.id;
  const workspaceId = actor.activeOrganizationId;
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
    userId,
    workspaceId,
    provider: "google",
  });
  if (!nonceCheck.ok) {
    return redirectWithError(`${nonceCheck.error} Please try again.`);
  }

  const wsId = nonceCheck.workspaceId;

  const oauth2Client = createOAuth2Client();
  if (!oauth2Client) {
    return redirectWithError("Google OAuth credentials not configured.");
  }

  // Exchange code for tokens
  const { tokens } = await oauth2Client.getToken(code);

  if (!tokens.refresh_token) {
    return redirectWithError(
      "No refresh token received. Please revoke access at myaccount.google.com/permissions and try again.",
    );
  }

  // Fetch connected Google account email
  oauth2Client.setCredentials(tokens);
  let accountEmail: string | null = null;
  try {
    const res = await fetch(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      },
    );
    if (res.ok) {
      const info = (await res.json()) as { email?: string };
      accountEmail = info.email ?? null;
    }
  } catch (error) {
    log.error(error, "google callback userinfo fetch failed");
  }

  const encrypted = encryptSecret(tokens.refresh_token);

  const set: Partial<typeof workspaceSettings.$inferInsert> = {
    gcalEnabled: true,
    gcalAccountEmail: accountEmail,
    gcalCalendarId: "primary",
    gcalRefreshTokenCiphertext: encrypted.ciphertext,
    gcalRefreshTokenIv: encrypted.iv,
    gcalRefreshTokenTag: encrypted.tag,
    updatedAt: new Date(),
  };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: wsId, ...set, readMemberCalendars: true })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { ...set, readMemberCalendars: readMemberCalendarsOnConnect() },
    });
  await recordIntegrationSuccess(wsId, "gcal");
  await clearAccountCache(wsId, "google");
  await auditIntegration({ organization: { id: wsId }, user: session.user }, "gcal", "connected");

  const appUrl = getAppUrl();
  return NextResponse.redirect(
    `${appUrl}/settings/integrations?gcal=connected`,
  );
}

function getAppUrl(): string {
  return getHarlyPublicOrigin();
}

function redirectWithError(msg: string) {
  const url = new URL(`${getAppUrl()}/settings/integrations`);
  url.searchParams.set("gcal_error", msg);
  return NextResponse.redirect(url.toString());
}
