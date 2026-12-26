import { NextResponse, type NextRequest } from "next/server";

import { consumeMagicLinkToken, isPortalEnabled } from "@/lib/portal-auth";
import { auditPortalEvent, findActiveCandidateByEmail } from "@/lib/portal-credentials";
import { establishPortalSession } from "@/lib/portal-session";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { safePortalDestination, withPortalDestination } from "@/lib/portal-destination";

export const runtime = "nodejs";

function redirectTo(path: string, status = 303): NextResponse {
  return NextResponse.redirect(new URL(path, getHarlyPublicOrigin()), status);
}

/**
 * Opening an emailed link must never consume the one-time token: mail
 * scanners and link previewers issue GET requests. GET only forwards to the
 * confirmation page; the token is consumed by the POST below.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get("token");
  if (!token) return redirectTo("/portal/login?error=missing_token", 302);
  return redirectTo(
    withPortalDestination(
      `/portal/magic?token=${encodeURIComponent(token)}`,
      searchParams.get("next"),
    ),
    302,
  );
}

export async function POST(request: NextRequest) {
  // The confirm form is same-origin; refuse forged cross-site submissions that
  // could sign a victim into an attacker-chosen account.
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return redirectTo("/portal/login?error=invalid_token");
  }
  // Browsers also send Origin on form POSTs. Where present it must be this
  // deployment's public origin (the same check the passkey routes get from
  // WebAuthn's expectedOrigin), covering clients without Fetch Metadata.
  // The confirm page sets `referrer: no-referrer` to keep the token out of
  // referrers, so browsers send the opaque `Origin: null` for its form. That
  // is accepted only when Fetch Metadata (which sites cannot forge) says the
  // submission came from this origin.
  const origin = request.headers.get("origin");
  const opaqueSameOrigin =
    origin === "null" && request.headers.get("sec-fetch-site") === "same-origin";
  if (
    origin !== null &&
    !opaqueSameOrigin &&
    origin !== new URL(getHarlyPublicOrigin()).origin
  ) {
    return redirectTo("/portal/login?error=invalid_token");
  }

  let token: string | null = null;
  let next: unknown = null;
  try {
    const form = await request.formData();
    const value = form.get("token");
    token = typeof value === "string" ? value : null;
    next = form.get("next");
  } catch {
    token = null;
  }
  // Failures keep the destination so a fresh link still leads there.
  const fail = (error: string) =>
    redirectTo(withPortalDestination(`/portal/login?error=${error}`, next));
  if (!token) return fail("missing_token");

  const result = await consumeMagicLinkToken(token);
  if (!result) return fail("invalid_token");

  const workspaceId = result.workspaceId;
  if (!(await isPortalEnabled(workspaceId))) {
    return fail("no_workspace");
  }

  if (!(await getPortalAuthMethods(workspaceId)).magicLink) {
    return fail("method_disabled");
  }

  // A link is only ever issued to an existing candidate. If the candidate has
  // been removed since, the link is dead: signing in must not recreate them.
  let candidateId: string;
  try {
    const candidate = await findActiveCandidateByEmail(workspaceId, result.email);
    if (!candidate) return fail("invalid_token");
    candidateId = candidate.id;
  } catch {
    return fail("unavailable");
  }

  const ua = request.headers.get("user-agent") ?? undefined;
  await establishPortalSession(candidateId, workspaceId, ua);
  await auditPortalEvent({
    workspaceId,
    candidateId,
    email: result.email,
    action: "portal.login",
    metadata: { method: "magic_link" },
  });

  return redirectTo(safePortalDestination(next));
}
