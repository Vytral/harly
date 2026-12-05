import { hkdfSync } from "node:crypto";

/**
 * Purpose-specific subkey derived from a shared master secret with HKDF-SHA256.
 * Used when a feature has no dedicated secret and falls back to a shared one
 * (AI_ENCRYPTION_KEY or BETTER_AUTH_SECRET), so a key minted for one purpose
 * can never be replayed as another and the master secret is never used
 * directly. The salt and every purpose label are part of the derived value:
 * changing either makes data protected with the old subkey unreadable.
 */
export function deriveSubkeyBytes(masterSecret: string, purpose: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", masterSecret, "harly.subkey.v1", purpose, 32),
  );
}

/** {@link deriveSubkeyBytes} as a base64url string, for HMAC signing keys. */
export function deriveSubkey(masterSecret: string, purpose: string): string {
  return deriveSubkeyBytes(masterSecret, purpose).toString("base64url");
}
