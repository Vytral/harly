/**
 * Applies the workspace security policy inside the Better Auth endpoints, on the
 * session and the endpoint Better Auth itself resolved, so these routes do not
 * depend on how anything in front of them read the request.
 *
 * The policy lives in the web app, which registers it here. A covered endpoint
 * reached over HTTP with no policy registered is refused.
 */
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";

import { authEndpointPolicy, SIGN_IN_VERIFY_ENDPOINTS, type AuthEndpointPolicy } from "./endpoint-policy";

export type StaffSessionGuard = (input: {
  policy: Exclude<AuthEndpointPolicy, "none">;
  userId: string;
  email: string;
  sessionId: string;
  activeOrganizationId: string | null | undefined;
  headers: Headers;
}) => Promise<{ code: string; message: string } | null>;

let guard: StaffSessionGuard | null = null;

export function setStaffSessionGuard(next: StaffSessionGuard | null): void {
  guard = next;
}

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** A password was accepted and the code is still due. */
async function hasPendingSignIn(ctx: HookContext): Promise<boolean> {
  const cookie = ctx.context.createAuthCookie("two_factor");
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return false;
  const pending = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return Boolean(pending && new Date(pending.expiresAt).getTime() > Date.now());
}

/** The request as if the browser had not sent the session it still holds. */
function withoutSession(ctx: HookContext, request: Request): Headers {
  const dropped = [ctx.context.authCookies.sessionToken.name, ctx.context.authCookies.sessionData.name];
  const kept = (request.headers.get("cookie") ?? "").split(";").filter((part) => {
    // Trimmed as widely as the parser that reads the header trims it.
    const name = part.split("=")[0]!.trim();
    return !dropped.some((cookie) => name === cookie || name.startsWith(`${cookie}.`));
  });
  return new Headers({ cookie: kept.join(";") });
}

/** `hooks.before`; what it returns changes the request the endpoint sees. */
export async function applyStaffSessionGuard(ctx: HookContext): Promise<{ context: { headers: Headers } } | void> {
  // Server code calling `auth.api` has no request and checks for itself.
  if (!ctx.request || !ctx.path) return;
  const policy = authEndpointPolicy(ctx.path);
  if (policy === "none") return;

  const found = await getSessionFromCtx(ctx, { disableRefresh: true });
  // The endpoint reads the session itself, with whatever freshness it needs.
  ctx.context.session = null;
  // No session: signing in with a second factor, or a refusal of the endpoint.
  if (!found) return;

  if (!guard) {
    throw new APIError("SERVICE_UNAVAILABLE", { message: "The workspace security policy is not available." });
  }
  const session = found.session as typeof found.session & { activeOrganizationId?: string | null };
  const blocked = await guard({
    policy,
    userId: found.user.id,
    email: found.user.email,
    sessionId: session.id,
    activeOrganizationId: session.activeOrganizationId,
    headers: ctx.request.headers,
  });
  if (!blocked) return;
  // Somebody else may be finishing their sign-in on a browser that still holds
  // this session. It must not stop them, and it must not be the one that acts.
  if (SIGN_IN_VERIFY_ENDPOINTS.includes(ctx.path) && (await hasPendingSignIn(ctx))) {
    return { context: { headers: withoutSession(ctx, ctx.request) } };
  }
  throw new APIError(blocked.code === "session_ended" ? "UNAUTHORIZED" : "FORBIDDEN", blocked);
}
