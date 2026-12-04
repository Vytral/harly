import { isDemoMode } from "@harly/config";
import { NextResponse, type NextRequest } from "next/server";

import { auth } from "@/lib/auth";
import { logAuditEvent } from "@/lib/audit-log";
import {
  OPENROUTER_PKCE_COOKIE,
  exchangeOpenRouterCode,
  openPkceCookie,
} from "@/lib/ai/openrouter-oauth";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { getProvider } from "@/lib/ai/providers";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { saveAiSettingsAction } from "@/features/workspaces/ai-settings-actions";
import { verifyAndConsumeOauthStateNonce } from "@/server/oauth-state";

export const runtime = "nodejs";

/**
 * GET /api/integrations/openrouter/callback?code=...&state=...
 *
 * 1. Require a signed-in user who still holds settings:edit.
 * 2. Open the sealed PKCE cookie and match it to the state, user and workspace.
 * 3. Redeem the single-use state nonce.
 * 4. Exchange the code + verifier for the user's OpenRouter key.
 * 5. Save it through saveAiSettingsAction (encrypted, same checks as a pasted key).
 *
 * Errors redirect with a short code only; the key is never logged or echoed.
 */
export async function GET(req: NextRequest) {
  if (isDemoMode()) {
    return NextResponse.json({ error: "This action is disabled in the demo." }, { status: 403 });
  }
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return redirectWithError("unauthorized");
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const sealed = req.cookies.get(OPENROUTER_PKCE_COOKIE)?.value;

  if (!code || !state) {
    // User denied access, or OpenRouter sent no code.
    return redirectWithError("denied");
  }

  const workspaceId = session.session.activeOrganizationId;
  if (!workspaceId) {
    return redirectWithError("no_workspace");
  }

  // Checked before the nonce is spent so a user without the permission cannot
  // burn a pending connect.
  try {
    await requirePermission("settings:edit");
  } catch {
    return redirectWithError("forbidden");
  }

  const pkce = openPkceCookie(sealed);
  if (
    !pkce ||
    pkce.s !== state ||
    pkce.u !== session.user.id ||
    pkce.w !== workspaceId
  ) {
    return redirectWithError("invalid_state");
  }

  const nonceCheck = await verifyAndConsumeOauthStateNonce({
    state,
    userId: session.user.id,
    workspaceId,
    provider: "openrouter",
  });
  if (!nonceCheck.ok) {
    return redirectWithError("invalid_state");
  }

  const exchange = await exchangeOpenRouterCode({ code, verifier: pkce.v });
  if (!exchange.ok) {
    return redirectWithError("exchange_failed");
  }

  // Keep the existing model, endpoint and toggles when OpenRouter is already
  // the configured provider; otherwise start from the provider's default model.
  const status = await getWorkspaceAiStatus(workspaceId);
  const sameProvider = status.provider === "openrouter";
  const info = getProvider("openrouter");
  const modelId =
    (sameProvider ? status.modelId : null) ||
    info?.models[0]?.id ||
    info?.modelExample ||
    "openai/gpt-4o-mini";

  const saved = await saveAiSettingsAction({
    provider: "openrouter",
    modelId,
    apiKey: exchange.key,
    baseUrl: sameProvider ? (status.baseUrl ?? undefined) : undefined,
    enabled: sameProvider && status.hasApiKey ? status.enabled : true,
    autoScore: sameProvider ? status.autoScore : false,
  });
  if (!saved.ok) {
    return redirectWithError("save_failed");
  }

  await logAuditEvent({
    workspaceId,
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: "integration.openrouter.connected",
    resourceType: "ai_provider",
    metadata: { provider: "openrouter", modelId },
  });

  return finish(`${getHarlyPublicOrigin()}/settings/ai?openrouter=connected`);
}

function redirectWithError(code: string) {
  const url = new URL(`${getHarlyPublicOrigin()}/settings/ai`);
  url.searchParams.set("openrouter_error", code);
  return finish(url.toString());
}

/** Every outcome clears the one-time PKCE cookie. */
function finish(location: string) {
  const res = NextResponse.redirect(location);
  res.cookies.set(OPENROUTER_PKCE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/api/integrations/openrouter",
    maxAge: 0,
  });
  return res;
}
