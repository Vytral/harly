import "server-only";

import { and, eq } from "drizzle-orm";

import { db, member, passkeys, session as sessions, user, workspaceSettings } from "@harly/db";

import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { extractRequestMeta } from "@/lib/audit-log";
import { mustSetUp2fa } from "@/lib/two-factor";
import {
  detectSuspiciousSession,
  getTrustedClientIp,
  isEmailDomainAllowed,
  isIpAllowed,
} from "@/server/security/policy";

import { recordRefusal } from "./service";

/**
 * The workspace's security policy, asked by the download route itself. Temporary:
 * remove this file and its one call once session APIs have a central guard.
 */
export async function refusedByWorkspacePolicy(request: Request, candidateId: string): Promise<boolean> {
  const context = await getWorkspaceContextOrNull();
  // Without a session the data function refuses.
  if (!context) return false;
  const workspaceId = context.organization.id;
  const [[settings], [membership], [account], [passkey], [current]] = await Promise.all([
    db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId)),
    db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, context.user.id), eq(member.organizationId, workspaceId))),
    db
      .select({ twoFactorEnabled: user.twoFactorEnabled, mustChangePassword: user.mustChangePassword })
      .from(user)
      .where(eq(user.id, context.user.id)),
    db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, context.user.id)).limit(1),
    db
      .select({ ipAddress: sessions.ipAddress, userAgent: sessions.userAgent })
      .from(sessions)
      .where(eq(sessions.id, context.session.id)),
  ]);
  const ip = getTrustedClientIp(request);
  const list = (value: unknown) => (Array.isArray(value) ? (value as string[]) : []);
  const refused =
    !isIpAllowed(ip, list(settings?.securityIpAllowlist)) ||
    !isEmailDomainAllowed(context.user.email, list(settings?.securityAllowedDomains)) ||
    ((settings?.securityRiskDetectionEnabled ?? true) &&
      detectSuspiciousSession({
        previousIp: current?.ipAddress,
        currentIp: ip,
        previousUserAgent: current?.userAgent,
        currentUserAgent: request.headers.get("user-agent"),
      })) ||
    Boolean(account?.mustChangePassword) ||
    mustSetUp2fa({
      workspaceRequires2fa: settings?.require2fa ?? false,
      userHas2fa: Boolean(account?.twoFactorEnabled) || Boolean(passkey),
      roleKey: membership?.role,
    }) ||
    Boolean(settings?.securityRequirePasskey && !passkey);
  if (refused) await recordRefusal(context, candidateId, "download", "policy", extractRequestMeta(request));
  return refused;
}
