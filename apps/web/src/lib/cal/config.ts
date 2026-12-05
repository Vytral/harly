import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { decryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import {
  hasStoredWebhookSecret,
  resolveWebhookSecret,
} from "@/lib/webhook-secrets";

function calStoredSecret(row: {
  calWebhookSecret: string | null;
  calWebhookSecretCiphertext: string | null;
  calWebhookSecretIv: string | null;
  calWebhookSecretTag: string | null;
}) {
  return {
    plaintext: row.calWebhookSecret,
    ciphertext: row.calWebhookSecretCiphertext,
    iv: row.calWebhookSecretIv,
    tag: row.calWebhookSecretTag,
  };
}

export const DEFAULT_CAL_BASE_URL = "https://api.cal.com/v2";

function normalizeConfiguredBaseUrl(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export type WorkspaceCalStatus = {
  enabled: boolean;
  baseUrl: string;
  bookingUrl: string | null;
  defaultEventTypeId: number | null;
  /** True only when an API key is stored (never the key itself). */
  hasApiKey: boolean;
  /** True when a webhook signing secret exists. */
  hasWebhookSecret: boolean;
  /** False when AI_ENCRYPTION_KEY is missing/invalid , Cal.com can't be used. */
  encryptionReady: boolean;
};

/** Public-safe Cal.com status for the settings UI. Never returns the API key. */
export async function getWorkspaceCalStatus(
  workspaceId: string,
  database: typeof db = db,
): Promise<WorkspaceCalStatus> {
  const [row] = await database
    .select({
      calEnabled: workspaceSettings.calEnabled,
      calBaseUrl: workspaceSettings.calBaseUrl,
      calBookingUrl: workspaceSettings.calBookingUrl,
      calDefaultEventTypeId: workspaceSettings.calDefaultEventTypeId,
      calApiKeyCiphertext: workspaceSettings.calApiKeyCiphertext,
      calWebhookSecret: workspaceSettings.calWebhookSecret,
      calWebhookSecretCiphertext: workspaceSettings.calWebhookSecretCiphertext,
      calWebhookSecretIv: workspaceSettings.calWebhookSecretIv,
      calWebhookSecretTag: workspaceSettings.calWebhookSecretTag,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  return {
    enabled: Boolean(row?.calEnabled),
    baseUrl: row?.calBaseUrl || DEFAULT_CAL_BASE_URL,
    bookingUrl: row?.calBookingUrl ?? null,
    defaultEventTypeId: row?.calDefaultEventTypeId ?? null,
    hasApiKey: Boolean(row?.calApiKeyCiphertext),
    hasWebhookSecret: row ? hasStoredWebhookSecret(calStoredSecret(row)) : false,
    encryptionReady: isEncryptionConfigured(),
  };
}

export type WorkspaceCalConfig = {
  apiKey: string;
  baseUrl: string;
  bookingUrl: string | null;
  defaultEventTypeId: number | null;
  webhookSecret: string | null;
};

/**
 * Resolve a usable Cal.com config (with decrypted API key) for a workspace, or
 * null when Cal.com is disabled / unconfigured / the master key is missing.
 */
export async function getWorkspaceCalConfig(
  workspaceId: string,
  database: typeof db = db,
): Promise<WorkspaceCalConfig | null> {
  if (!isEncryptionConfigured()) {
    return null;
  }

  const [row] = await database
    .select({
      calEnabled: workspaceSettings.calEnabled,
      calBaseUrl: workspaceSettings.calBaseUrl,
      calBookingUrl: workspaceSettings.calBookingUrl,
      calDefaultEventTypeId: workspaceSettings.calDefaultEventTypeId,
      calApiKeyCiphertext: workspaceSettings.calApiKeyCiphertext,
      calApiKeyIv: workspaceSettings.calApiKeyIv,
      calApiKeyTag: workspaceSettings.calApiKeyTag,
      calWebhookSecret: workspaceSettings.calWebhookSecret,
      calWebhookSecretCiphertext: workspaceSettings.calWebhookSecretCiphertext,
      calWebhookSecretIv: workspaceSettings.calWebhookSecretIv,
      calWebhookSecretTag: workspaceSettings.calWebhookSecretTag,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  if (
    !row ||
    !row.calEnabled ||
    !row.calApiKeyCiphertext ||
    !row.calApiKeyIv ||
    !row.calApiKeyTag
  ) {
    return null;
  }

  try {
    const apiKey = decryptSecret({
      ciphertext: row.calApiKeyCiphertext,
      iv: row.calApiKeyIv,
      tag: row.calApiKeyTag,
    });

    const baseUrl = normalizeConfiguredBaseUrl(row.calBaseUrl);
    if (!baseUrl) return null;

    return {
      apiKey,
      baseUrl,
      bookingUrl: row.calBookingUrl ?? null,
      defaultEventTypeId: row.calDefaultEventTypeId ?? null,
      webhookSecret: resolveWebhookSecret(calStoredSecret(row)),
    };
  } catch {
    return null;
  }
}


/**
 * The workspace's Cal.com webhook signing secret (encrypted-first, legacy
 * plaintext fallback), or null when none is stored or it cannot be decrypted.
 * Unlike getWorkspaceCalConfig this does not require Cal.com to be enabled, so
 * the inbound webhook can authenticate independently of API-key state.
 */
export async function getWorkspaceCalWebhookSecret(
  workspaceId: string,
  database: typeof db = db,
): Promise<string | null> {
  const [row] = await database
    .select({
      calWebhookSecret: workspaceSettings.calWebhookSecret,
      calWebhookSecretCiphertext: workspaceSettings.calWebhookSecretCiphertext,
      calWebhookSecretIv: workspaceSettings.calWebhookSecretIv,
      calWebhookSecretTag: workspaceSettings.calWebhookSecretTag,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row ? resolveWebhookSecret(calStoredSecret(row)) : null;
}
