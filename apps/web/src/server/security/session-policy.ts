/**
 * The workspace security policy for one staff session. Shared by proxy.ts (by
 * path, before a route runs) and the workspace resolver (every page, server
 * action and route that asks for the workspace), so both answer the same.
 * Database modules load on demand to keep them out of the proxy's cold path.
 */
import { mustSetUp2fa } from "@/lib/two-factor";

import {
  detectSuspiciousSession,
  isEmailDomainAllowed,
  isIpAllowed,
} from "./policy";
import { resolveClientIp } from "./client-ip";

/** Stable codes of the 403 (401 for `session_ended`) JSON answers. */
export type PolicyBlockCode =
  | "ip_not_allowed"
  | "email_domain_not_allowed"
  | "session_ended"
  | "session_suspicious"
  | "membership_inactive"
  | "password_change_required"
  | "two_factor_required"
  | "passkey_required";

export type PolicyBlock = {
  code: PolicyBlockCode;
  message: string;
  /** The page where the member can satisfy the policy, when there is one. */
  gate?: "/change-password" | "/setup-2fa" | "/account?tab=security" | "/no-workspace";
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
  membership_inactive: "Your membership of this workspace is not active.",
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
  /**
   * For requests that can name a workspace other than the active one: every
   * membership must be active and its policy satisfied.
   */
  everyWorkspace?: boolean;
};

/** The membership a session acts in, and the facts the policy judges it by. */
export async function readStaffAccess(input: SessionPolicyInput) {
  const { db, member, organization, passkeys, session, user, workspaceSettings } = await import("@harly/db");
  const { asc, desc, eq, sql } = await import("drizzle-orm");

  // One query: each one costs round trips, on every request.
  const memberships = db
    .select({
      organizationId: organization.id,
      organizationName: organization.name,
      organizationSlug: organization.slug,
      organizationLogo: organization.logo,
      memberId: member.id,
      role: member.role,
      status: member.status,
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
    .where(eq(member.userId, input.userId))
    .orderBy(
      // An active membership counts before a suspended one.
      desc(sql`${member.status} = 'active'`),
      desc(sql`${member.organizationId} = ${input.activeOrganizationId ?? ""}`),
      asc(organization.name),
    );
  const rows = await (input.everyWorkspace ? memberships : memberships.limit(1));

  return {
    membership: rows[0] ?? null,
    /**
     * What keeps the session out, or null. A suspicious session is deleted
     * here. No membership: there is no workspace to reach.
     */
    async judge(): Promise<PolicyBlock | null> {
      for (const facts of rows) {
        const blocked = await judge(input, facts);
        if (blocked) return blocked;
      }
      return null;
    },
  };
}

/** What keeps this session out of its workspace, or null. Lookup errors propagate: callers fail closed. */
export async function evaluateSessionPolicy(input: SessionPolicyInput): Promise<PolicyBlock | null> {
  return (await readStaffAccess(input)).judge();
}

/** A stored list that cannot be read must not count as "no restriction". */
function readList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) return value;
  throw new Error("The workspace security policy is unreadable.");
}

type Facts = {
  status: string;
  require2fa: boolean | null;
  ipAllowlist: unknown;
  allowedDomains: unknown;
  requirePasskey: boolean | null;
  riskDetectionEnabled: boolean | null;
  twoFactorEnabled: boolean | null;
  mustChangePassword: boolean | null;
  passkeyId: string | null;
  sessionId: string | null;
  sessionIp: string | null;
  sessionUserAgent: string | null;
};

async function judge(input: SessionPolicyInput, facts: Facts): Promise<PolicyBlock | null> {
  // Suspension deletes sessions but does not stop the member signing in again.
  if (facts.status !== "active") return block("membership_inactive", "/no-workspace");

  // The signed cookie outlives a deleted session by a few minutes.
  if (!facts.sessionId) return block("session_ended");

  const requestIp = resolveClientIp(input.headers);
  if (!isIpAllowed(requestIp, readList(facts.ipAllowlist))) return block("ip_not_allowed");

  if (!isEmailDomainAllowed(input.email, readList(facts.allowedDomains))) return block("email_domain_not_allowed");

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
    const { db, session } = await import("@harly/db");
    const { eq } = await import("drizzle-orm");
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
    return block("passkey_required", facts.twoFactorEnabled ? "/account?tab=security" : "/setup-2fa");
  }

  return null;
}
