import { hkdfSync } from "node:crypto";

/**
 * Purpose-specific subkey derived from a shared master secret with HKDF-SHA256.
 * Used when a feature has no dedicated secret and falls back to
 * AI_ENCRYPTION_KEY, so a signature minted for one purpose can never be
 * replayed as another and the master key is never used directly as an HMAC key.
 * Only for short-lived tokens: it does not touch the key used for ciphertext.
 */
export function deriveSubkey(masterSecret: string, purpose: string): string {
  return Buffer.from(
    hkdfSync("sha256", masterSecret, "harly.subkey.v1", purpose, 32),
  ).toString("base64url");
}
