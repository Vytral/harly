import "server-only";

import { decryptSecret, encryptSecret } from "@/lib/crypto";

/**
 * Inbound webhook secrets (Cal.com, inbound email, DocuSeal) used to be stored
 * as plaintext. New writes are AES-GCM encrypted into ciphertext/iv/tag columns
 * and the plaintext column is nulled; reads prefer the encrypted columns and
 * fall back to a legacy plaintext value so existing workspaces keep working.
 */

export const MIN_WEBHOOK_SECRET_LENGTH = 24;

export type StoredWebhookSecret = {
  plaintext: string | null | undefined;
  ciphertext: string | null | undefined;
  iv: string | null | undefined;
  tag: string | null | undefined;
};

export type SealedWebhookSecret = {
  ciphertext: string;
  iv: string;
  tag: string;
};

/** True when any form (encrypted or legacy plaintext) of the secret is stored. */
export function hasStoredWebhookSecret(stored: StoredWebhookSecret): boolean {
  return Boolean(stored.ciphertext && stored.iv && stored.tag) || Boolean(stored.plaintext);
}

/**
 * Resolve the secret. Encrypted columns win; an encrypted value that cannot be
 * decrypted (missing/rotated key) resolves to null rather than silently
 * falling back, so verification fails closed.
 */
export function resolveWebhookSecret(stored: StoredWebhookSecret): string | null {
  if (stored.ciphertext && stored.iv && stored.tag) {
    try {
      return decryptSecret({
        ciphertext: stored.ciphertext,
        iv: stored.iv,
        tag: stored.tag,
      });
    } catch {
      return null;
    }
  }
  return stored.plaintext || null;
}

export function sealWebhookSecret(plaintext: string): SealedWebhookSecret {
  return encryptSecret(plaintext);
}

export function isStrongWebhookSecret(value: string): boolean {
  return value.length >= MIN_WEBHOOK_SECRET_LENGTH;
}
