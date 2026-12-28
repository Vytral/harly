/**
 * The workspace security policy for one staff session. Shared by proxy.ts (by
 * path, before a route runs) and the workspace resolver (every page, server
 * action and route that asks for the workspace), so both answer the same.
 * Database modules load on demand to keep them out of the proxy's cold path.
 */
import { mustSetUp2fa } from "@/lib/two-factor";

import {
  detectSuspiciousSession,
  getTrustedClientIp,
  isEmailDomainAllowed,
  isIpAllowed,
} from "./policy";

/** Stable codes of the 403 (401 for `session_ended`) JSON answers. */
export type PolicyBlockCode =
  | "ip_not_allowed"
  | "email_domain_not_allowed"
  | "session_ended"
  | "session_suspicious"
  | "password_change_required"
  | "two_factor_required"
  | "passkey_required";

export type PolicyBlock = {
  code: PolicyBlockCode;
  message: string;
  /** The page where the member can satisfy the policy, when there is one. */
  gate?: "/change-password" | "/setup-2fa" | "/account";
};

/**
 * Request header the proxy sets on a page read of a security screen: the
 * "set up a factor / change your password first" rules do not apply to it, so
 * the member can do exactly that. Always overwritten by the proxy.
 */
export const SETUP_WAIVER_HEADER = "x-harly-setup-waiver";

const MESSAGES: Record<PolicyBlockCode, string> = {
  ip_not_allowed: "Workspace access is restricted by IP policy.",
  email_domain_not_allowed: "Your email domain is not allowed for this workspace.",
  session_ended: "Your session has ended. Please sign in again.",
  session_suspicious: "Suspicious session activity detected. Please sign in again.",
  password_change_required: "Change your temporary password before continuing.",
  two_factor_required: "Set up two-factor authentication before continuing.",
  passkey_required: "Register a passkey before continuing.",
};

function block(code: PolicyBlockCode, gate?: PolicyBlock["gate"]): PolicyBlock {
  return { code, message: MESSAGES[code], gate };
}

export type SessionPolicyInput = {
  userId: string;
  email: string;
  sessionId: string;
  /** The session's active workspace; without a membership there, the first one by name applies. */
  activeOrganizationId?: string | null;
  headers: Pick<Headers, "get">;
  waiveSetup: boolean;
};

/**
 * Returns what keeps this session out of its workspace, or null. A suspicious
 * session is deleted here. Lookup errors propagate: callers fail closed.
 */
export async function evaluateSessionPolicy(input: SessionPolicyInput): Promise<PolicyBlock | null> {
  const { db, member, organization, passkeys, session, user, workspaceSettings } = await import("@harly/db");
  const { and, asc, desc, eq, sql } = await import("drizzle-orm");

  const [facts] = await db
    .select({
      require2fa: workspaceSettings.require2fa,
      ipAllowlist: workspaceSettings.securityIpAllowlist,
      allowedDomains: workspaceSettings.securityAllowedDomains,
      requirePasskey: workspaceSettings.securityRequirePasskey,
      riskDetectionEnabled: workspaceSettings.securityRiskDetectionEnabled,
      twoFactorEnabled: user.twoFactorEnabled,
      mustChangePassword: user.mustChangePassword,
      passkeyId: passkeys.id,
      sessionId: session.id,
      sessionIp: session.ipAddress,
      sessionUserAgent: session.userAgent,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, member.organizationId))
    .leftJoin(session, eq(session.id, input.sessionId))
    .leftJoin(passkeys, eq(passkeys.userId, member.userId))
    .where(and(eq(member.userId, input.userId), eq(member.status, "active")))
    .orderBy(
      desc(sql`${member.organizationId} = ${input.activeOrganizationId ?? ""}`),
      asc(organization.name),
    )
    .limit(1);

  // No active membership: there is no workspace to reach.
  if (!facts) return null;

  // The signed cookie outlives a deleted session by a few minutes.
  if (!facts.sessionId) return block("session_ended");

  const requestIp = getTrustedClientIp(input);
  const ipAllowlist = Array.isArray(facts.ipAllowlist) ? (facts.ipAllowlist as string[]) : [];
  if (!isIpAllowed(requestIp, ipAllowlist)) return block("ip_not_allowed");

  const allowedDomains = Array.isArray(facts.allowedDomains) ? (facts.allowedDomains as string[]) : [];
  if (!isEmailDomainAllowed(input.email, allowedDomains)) return block("email_domain_not_allowed");

  if (
    // Same default as the schema and the settings UI (enabled).
    (facts.riskDetectionEnabled ?? true) &&
    detectSuspiciousSession({
      previousIp: facts.sessionIp,
      currentIp: requestIp,
      previousUserAgent: facts.sessionUserAgent,
      currentUserAgent: input.headers.get("user-agent"),
    })
  ) {
    await db.delete(session).where(eq(session.id, input.sessionId));
    return block("session_suspicious");
  }

  if (input.waiveSetup) return null;

  // A forced password change takes priority over the 2FA gate: the member
  // must replace the owner-set temporary password before anything else.
  if (facts.mustChangePassword) return block("password_change_required", "/change-password");

  // A passkey is a valid second factor too, not just TOTP.
  const hasPasskey = Boolean(facts.passkeyId);
  if (
    mustSetUp2fa({
      workspaceRequires2fa: facts.require2fa ?? false,
      userHas2fa: Boolean(facts.twoFactorEnabled) || hasPasskey,
      roleKey: null,
    })
  ) {
    return block("two_factor_required", "/setup-2fa");
  }

  // /setup-2fa sends anyone who already has a second factor away, so a member
  // with an authenticator app adds the passkey on their account page.
  if (facts.requirePasskey && !hasPasskey) {
    return block("passkey_required", facts.twoFactorEnabled ? "/account" : "/setup-2fa");
  }

  return null;
}
