import { isDemoMode } from "@harly/config";
import { NextResponse, type NextRequest } from "next/server";

import { auth } from "@/lib/auth";
import { isEncryptionConfigured } from "@/lib/crypto";
import {
  OPENROUTER_CALLBACK_PATH,
  OPENROUTER_PKCE_COOKIE,
  OPENROUTER_PKCE_TTL_SECONDS,
  buildOpenRouterAuthUrl,
  generatePkcePair,
  sealPkceCookie,
} from "@/lib/ai/openrouter-oauth";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { createInstallState } from "@/server/oauth-state";

export const runtime = "nodejs";

/**
 * GET /api/integrations/openrouter/install
 *
 * Starts "Connect with OpenRouter" (OAuth PKCE). Requires settings:edit, the
 * same permission as saving AI settings. Creates a single-use state nonce
 * bound to the user + workspace, seals the PKCE verifier into a short-lived
 * httpOnly cookie, then redirects to OpenRouter.
 */
export async function GET(req: NextRequest) {
  if (isDemoMode()) {
    return NextResponse.json({ error: "This action is disabled in the demo." }, { status: 403 });
  }
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const workspaceId = session.session.activeOrganizationId;
  if (!workspaceId) {
    return NextResponse.json({ error: "No workspace available for this account." }, { status: 400 });
  }

  try {
    await requirePermission("settings:edit");
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const origin = getHarlyPublicOrigin();
  if (!isEncryptionConfigured()) {
    return NextResponse.redirect(`${origin}/settings/ai?openrouter_error=encryption`);
  }

  const { verifier, challenge } = generatePkcePair();
  const state = await createInstallState({
    userId: session.user.id,
    workspaceId,
    provider: "openrouter",
  });

  const res = NextResponse.redirect(
    buildOpenRouterAuthUrl({
      callbackUrl: `${origin}${OPENROUTER_CALLBACK_PATH}`,
      challenge,
      state,
    }),
  );
  res.cookies.set(
    OPENROUTER_PKCE_COOKIE,
    sealPkceCookie({ v: verifier, s: state, u: session.user.id, w: workspaceId }),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: origin.startsWith("https://"),
      path: "/api/integrations/openrouter",
      maxAge: OPENROUTER_PKCE_TTL_SECONDS,
    },
  );
  return res;
}
