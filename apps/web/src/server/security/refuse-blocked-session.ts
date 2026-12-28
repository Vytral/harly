import "server-only";

import { NextResponse } from "next/server";

import { evaluateSessionPolicy } from "./session-policy";

/**
 * For account routes that read the staff session themselves (passkeys): the
 * handler's own check, behind the proxy's. The setup rules are waived, since
 * these are the routes that satisfy them.
 */
export async function refuseBlockedSession(
  session: { user: { id: string; email: string }; session: { id: string; activeOrganizationId?: string | null } },
  headers: Headers,
): Promise<NextResponse | null> {
  const blocked = await evaluateSessionPolicy({
    userId: session.user.id,
    email: session.user.email,
    sessionId: session.session.id,
    activeOrganizationId: session.session.activeOrganizationId,
    headers,
    waiveSetup: true,
  });
  if (!blocked) return null;
  return NextResponse.json(
    { error: blocked.message, code: blocked.code },
    { status: blocked.code === "session_ended" ? 401 : 403 },
  );
}
