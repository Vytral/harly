"use server";

import crypto from "node:crypto";
import { headers } from "next/headers";
import { getTranslations } from "@/i18n/server";
import { and, eq, ne } from "drizzle-orm";
import {
  db,
  passkeys,
  workspaceSettings,
  oauthProviders,
  account as authAccounts,
  session as authSessions,
  user as authUsers,
} from "@harly/db";
import { auth } from "@/lib/auth";
import { logAuditEvent } from "@/lib/audit-log";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { createLogger } from "@/lib/logger";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { evaluateSessionPolicy } from "@/server/security/session-policy";
import {
  getTrustedClientIp,
  isEmailDomainAllowed,
  isIpAllowed,
  normalizeSecurityPolicy,
} from "@/server/security/policy";
import { requireSensitiveReauth } from "@/server/security/reauth";
import {
  LOGIN_METHODS,
  parseEnabledLoginMethods,
  type LoginMethod,
} from "@/features/auth/login-methods";

const log = createLogger("security");

async function getSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new Error("Unauthorized");
  return session;
}

export async function deletePasskeyAction(passkeyId: string) {
  assertNotDemo();
  const session = await getSession();
  const { organization } = await getWorkspaceContext();
  await requireSensitiveReauth(session.user.id, organization.id);

  await db
    .delete(passkeys)
    .where(
      and(eq(passkeys.id, passkeyId), eq(passkeys.userId, session.user.id)),
    );

  await logAuditEvent({
    workspaceId: organization.id,
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: "passkey.deleted",
    resourceType: "passkey",
    resourceId: passkeyId,
    severity: "warning",
  });
}

export async function toggleForce2FAAction(
  require2fa: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const { organization, roleKey, user } =
      await requirePermission("security:manage");
    if (roleKey !== "owner")
      throw new Error(t("ownersOnlySetting"));
    await requireSensitiveReauth(user.id, organization.id);

    await db
      .insert(workspaceSettings)
      .values({ organizationId: organization.id, require2fa })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { require2fa },
      });

    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: require2fa ? "settings.2fa_enforced" : "settings.2fa_unenforced",
      severity: "critical",
      metadata: { require2fa },
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "toggleForce2FAAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("failed"),
    };
  }
}

export async function updateAdvancedSecurityPolicyAction(input: {
  ipAllowlist: string[];
  allowedDomains: string[];
  riskDetectionEnabled: boolean;
  reauthMinutes: number;
  requirePasskey: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const { organization, roleKey, user } = await requirePermission("security:manage");
    if (roleKey !== "owner") throw new Error(t("ownersOnlySecurityPolicy"));
    await requireSensitiveReauth(user.id, organization.id);
    const policy = normalizeSecurityPolicy(input);
    // Saving a rule that excludes its own author would lock them out of this page.
    const clientIp = getTrustedClientIp({ headers: await headers() });
    if (!isIpAllowed(clientIp, policy.ipAllowlist)) {
      // The list matches IPv4 only, so adding an IPv6 address would not help.
      const overIpv6 = clientIp?.replace(/^::ffff:/i, "").includes(":");
      return { ok: false, error: overIpv6 ? t("allowlistNoIpv6") : t("allowlistExcludesYou") };
    }
    if (!isEmailDomainAllowed(user.email, policy.allowedDomains)) {
      return { ok: false, error: t("domainsExcludeYou") };
    }
    await db.insert(workspaceSettings).values({
      organizationId: organization.id,
      securityIpAllowlist: policy.ipAllowlist,
      securityAllowedDomains: policy.allowedDomains,
      securityRiskDetectionEnabled: policy.riskDetectionEnabled,
      securityReauthMinutes: policy.reauthMinutes,
      securityRequirePasskey: policy.requirePasskey,
    }).onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: {
        securityIpAllowlist: policy.ipAllowlist,
        securityAllowedDomains: policy.allowedDomains,
        securityRiskDetectionEnabled: policy.riskDetectionEnabled,
        securityReauthMinutes: policy.reauthMinutes,
        securityRequirePasskey: policy.requirePasskey,
        updatedAt: new Date(),
      },
    });
    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "settings.advanced_security_updated",
      severity: "critical",
      metadata: { ipCount: policy.ipAllowlist.length, domainCount: policy.allowedDomains.length, requirePasskey: policy.requirePasskey },
    });
    return { ok: true };
  } catch (error) {
    log.error(error, "updateAdvancedSecurityPolicyAction failed");
    return { ok: false, error: error instanceof Error ? error.message : t("failed") };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// OAuth Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export type OAuthProvider = "google" | "microsoft" | "github" | "linkedin";
export type OAuthActionResult = { ok: boolean; error?: string };

export type OAuthProviderConfig = {
  id: string;
  provider: OAuthProvider;
  clientId: string;
  enabled: boolean;
  hasSecret: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/** List all OAuth providers configured for this workspace. */
export async function listOAuthProvidersAction(): Promise<
  OAuthProviderConfig[]
> {
  // Client IDs + secret presence are security posture: same gate as the
  // writes below (security:manage).
  const { organization } = await requirePermission("security:manage");

  const rows = await db
    .select()
    .from(oauthProviders)
    .where(eq(oauthProviders.workspaceId, organization.id))
    .orderBy(oauthProviders.provider);

  return rows.map((r) => ({
    id: r.id,
    provider: r.provider as OAuthProvider,
    clientId: r.clientId,
    enabled: r.enabled,
    hasSecret: Boolean(r.clientSecretCiphertext),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

/** Save or update OAuth provider credentials (Client ID + Secret). */
export async function saveOAuthProviderAction(input: {
  provider: OAuthProvider;
  clientId: string;
  clientSecret?: string;
  enabled?: boolean;
}): Promise<OAuthActionResult> {
  const t = await getTranslations("server.security.actions");
  try {
    const { organization, roleKey, user } =
      await requirePermission("security:manage");
    if (roleKey !== "owner") {
      return { ok: false, error: t("ownersOnlyOAuth") };
    }
    assertNotDemo();

    if (!isEncryptionConfigured()) {
      return {
        ok: false,
        error: t("encryptionKeyMissing"),
      };
    }

    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret?.trim();

    if (!clientId) {
      return { ok: false, error: t("clientIdRequired") };
    }

    const existing = await db.query.oauthProviders.findFirst({
      where: and(
        eq(oauthProviders.workspaceId, organization.id),
        eq(oauthProviders.provider, input.provider),
      ),
    });

    if (!clientSecret && !existing?.clientSecretCiphertext) {
      return {
        ok: false,
        error: t("clientSecretRequired"),
      };
    }

    const encrypted = clientSecret ? encryptSecret(clientSecret) : null;

    await db
      .insert(oauthProviders)
      .values({
        workspaceId: organization.id,
        provider: input.provider,
        clientId,
        clientSecretCiphertext: encrypted?.ciphertext ?? null,
        clientSecretIv: encrypted?.iv ?? null,
        clientSecretTag: encrypted?.tag ?? null,
        enabled: input.enabled ?? true,
      })
      .onConflictDoUpdate({
        target: [oauthProviders.workspaceId, oauthProviders.provider],
        set: {
          clientId,
          ...(encrypted
            ? {
                clientSecretCiphertext: encrypted.ciphertext,
                clientSecretIv: encrypted.iv,
                clientSecretTag: encrypted.tag,
              }
            : {}),
          enabled: input.enabled ?? existing?.enabled ?? true,
          updatedAt: new Date(),
        },
      });

    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "oauth.configured",
      severity: "warning",
      metadata: { provider: input.provider },
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "saveOAuthProviderAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("failed"),
    };
  }
}

/** Toggle an OAuth provider enabled/disabled. */
export async function toggleOAuthProviderAction(
  providerId: string,
  enabled: boolean,
): Promise<OAuthActionResult> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const { organization, roleKey, user } =
      await requirePermission("security:manage");
    if (roleKey !== "owner") {
      return { ok: false, error: t("ownersOnlySetting") };
    }

    await db
      .update(oauthProviders)
      .set({ enabled, updatedAt: new Date() })
      .where(
        and(
          eq(oauthProviders.id, providerId),
          eq(oauthProviders.workspaceId, organization.id),
        ),
      );

    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: enabled ? "oauth.enabled" : "oauth.disabled",
      severity: "warning",
      metadata: { providerId },
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "toggleOAuthProviderAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("failed"),
    };
  }
}

/** Delete an OAuth provider configuration. */
export async function deleteOAuthProviderAction(
  providerId: string,
): Promise<OAuthActionResult> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const { organization, roleKey, user } =
      await requirePermission("security:manage");
    if (roleKey !== "owner") {
      return {
        ok: false,
        error: t("ownersOnlyOAuthDelete"),
      };
    }

    const [row] = await db
      .select()
      .from(oauthProviders)
      .where(
        and(
          eq(oauthProviders.id, providerId),
          eq(oauthProviders.workspaceId, organization.id),
        ),
      )
      .limit(1);

    if (!row) {
      return { ok: false, error: t("providerNotFound") };
    }

    await db
      .delete(oauthProviders)
      .where(
        and(
          eq(oauthProviders.id, providerId),
          eq(oauthProviders.workspaceId, organization.id),
        ),
      );

    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "oauth.deleted",
      severity: "critical",
      metadata: { provider: row.provider },
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "deleteOAuthProviderAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("failed"),
    };
  }
}

/** Check which OAuth providers are configured (from DB or env vars). */
export async function getOAuthProviderStatus(): Promise<
  Record<OAuthProvider, { configured: boolean; source: "db" | "env" | null }>
> {
  const { organization } = await requirePermission("security:manage");

  const rows = await db
    .select()
    .from(oauthProviders)
    .where(eq(oauthProviders.workspaceId, organization.id));

  const dbProviders = new Map(rows.map((r) => [r.provider, r]));

  const providers: OAuthProvider[] = [
    "google",
    "microsoft",
    "github",
    "linkedin",
  ];
  const result: Record<
    OAuthProvider,
    { configured: boolean; source: "db" | "env" | null }
  > = {
    google: { configured: false, source: null },
    microsoft: { configured: false, source: null },
    github: { configured: false, source: null },
    linkedin: { configured: false, source: null },
  };

  for (const provider of providers) {
    const dbRow = dbProviders.get(provider);
    if (dbRow && dbRow.enabled && dbRow.clientSecretCiphertext) {
      result[provider] = { configured: true, source: "db" };
    } else {
      // Fallback to env vars
      const envKey = `${provider.toUpperCase()}_CLIENT_ID`;
      if (process.env[envKey]) {
        result[provider] = { configured: true, source: "env" };
      }
    }
  }

  return result;
}

/**
 * Complete an owner-forced password change. The member has an authenticated
 * session (they just signed in with the temporary password) but no way to
 * supply a "current" password meaningfully, so this sets the new hash directly,
 * clears the `mustChangePassword` flag, and revokes every OTHER session.
 */
export async function completeForcedPasswordChangeAction(input: {
  password: string;
}): Promise<{ ok: boolean; error?: string }> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user) return { ok: false, error: t("notSignedIn") };

    if (typeof input.password !== "string" || input.password.length < 8) {
      return { ok: false, error: t("passwordTooShort") };
    }

    const [userRow] = await db
      .select({ mustChangePassword: authUsers.mustChangePassword })
      .from(authUsers)
      .where(eq(authUsers.id, session.user.id))
      .limit(1);
    if (!userRow?.mustChangePassword) {
      return { ok: false, error: t("noPasswordChangeRequired") };
    }

    // The change ends every other session, so whoever may not be here may not
    // make it. The setup rules are waived: this is how one of them is met.
    const blocked = await evaluateSessionPolicy({
      userId: session.user.id,
      email: session.user.email,
      sessionId: session.session.id,
      activeOrganizationId: session.session.activeOrganizationId,
      headers: await headers(),
      waiveSetup: true,
    });
    if (blocked) return { ok: false, error: blocked.message };

    const { hashPassword } = await import("better-auth/crypto");
    const passwordHash = await hashPassword(input.password);

    const [credential] = await db
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .where(
        and(
          eq(authAccounts.userId, session.user.id),
          eq(authAccounts.providerId, "credential"),
        ),
      )
      .limit(1);

    if (credential) {
      await db
        .update(authAccounts)
        .set({ password: passwordHash, updatedAt: new Date() })
        .where(eq(authAccounts.id, credential.id));
    } else {
      await db.insert(authAccounts).values({
        id: crypto.randomUUID(),
        accountId: session.user.id,
        providerId: "credential",
        userId: session.user.id,
        password: passwordHash,
      });
    }

    await db
      .update(authUsers)
      .set({ mustChangePassword: false, updatedAt: new Date() })
      .where(eq(authUsers.id, session.user.id));

    // Revoke every OTHER session opened with the temporary password; keep the
    // current one so the member stays signed in on this device.
    await db
      .delete(authSessions)
      .where(
        and(
          eq(authSessions.userId, session.user.id),
          ne(authSessions.token, session.session.token),
        ),
      );

    await logAuditEvent({
      actorId: session.user.id,
      action: "member.forced_password_changed",
      severity: "info",
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "completeForcedPasswordChangeAction failed");
    return { ok: false, error: t("passwordChangeFailed") };
  }
}


// ─────────────────────────────────────────────────────────────────────────────
// Login method allow-list (which staff sign-in methods the login screen shows)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read the admin's curated allow-list of staff login methods. Returns the raw
 * selected methods (an empty array means "auto" — the login screen shows every
 * method that is actually configured). Owner-gated like the other security
 * settings, but does not require reauth: it is a display preference, not a
 * credential change.
 */
export async function getEnabledLoginMethodsAction(): Promise<LoginMethod[]> {
  const { organization } = await getWorkspaceContext();

  const [row] = await db
    .select({ enabledLoginMethods: workspaceSettings.enabledLoginMethods })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organization.id))
    .limit(1);

  return Array.from(parseEnabledLoginMethods(row?.enabledLoginMethods));
}

/**
 * Save the curated allow-list of staff login methods. Unknown values are
 * dropped. Passing an empty array resets to "auto" (show everything
 * configured). Owner-gated + audit-logged.
 */
export async function updateEnabledLoginMethodsAction(
  methods: LoginMethod[],
): Promise<{ ok: boolean; error?: string }> {
  const t = await getTranslations("server.security.actions");
  try {
    assertNotDemo();
    const { organization, roleKey, user } =
      await requirePermission("security:manage");
    if (roleKey !== "owner") {
      return { ok: false, error: t("ownersOnlySetting") };
    }

    // Validate + de-duplicate against the known method set, preserving the
    // canonical order so storage is stable.
    const requested = parseEnabledLoginMethods(methods);
    const normalized = LOGIN_METHODS.filter((method) =>
      requested.has(method),
    );

    await db
      .insert(workspaceSettings)
      .values({
        organizationId: organization.id,
        enabledLoginMethods: normalized,
      })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: {
          enabledLoginMethods: normalized,
          updatedAt: new Date(),
        },
      });

    await logAuditEvent({
      workspaceId: organization.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "settings.login_methods_updated",
      severity: "warning",
      metadata: {
        // "auto" when empty — record the effective intent for the audit trail.
        methods: normalized.length > 0 ? normalized : ["auto"],
      },
    });

    return { ok: true };
  } catch (error) {
    log.error(error, "updateEnabledLoginMethodsAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("failed"),
    };
  }
}
