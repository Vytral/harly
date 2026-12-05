/**
 * Authenticated symmetric encryption for secrets at rest: AI provider keys,
 * mailbox and SMTP credentials, OAuth/integration tokens and webhook secrets.
 * The web app re-exports this module (`@/lib/crypto`) so the auth package and
 * the app share one implementation.
 *
 * AES-256-GCM with a 12-byte random IV and a 16-byte tag per encryption.
 * Ciphertext, IV and tag are stored separately (all base64).
 *
 * Key ring, in order of preference:
 *   1. `AI_ENCRYPTION_KEY` (base64-encoded 32 bytes) when the operator set it.
 *   2. A key derived from `BETTER_AUTH_SECRET` with HKDF-SHA256 and the fixed
 *      purpose label below, so installs without AI_ENCRYPTION_KEY work with no
 *      extra configuration and the auth secret itself is never a cipher key.
 * Encryption always uses the first available key. Decryption tries every
 * key in order (GCM authentication rejects a wrong key), so an operator who
 * adds AI_ENCRYPTION_KEY later keeps every credential stored before readable.
 * A configured but malformed AI_ENCRYPTION_KEY disables secret storage instead
 * of silently falling back: the operator asked for that key and should know it
 * is not in use.
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

import { deriveSubkeyBytes } from "./derive-subkey";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * HKDF purpose label of the key derived from BETTER_AUTH_SECRET. Never change
 * it: every secret stored with the derived key depends on it.
 */
export const DERIVED_ENCRYPTION_KEY_PURPOSE = "secrets-at-rest.aes-256-gcm.v1";

export type EncryptedSecret = {
  ciphertext: string;
  iv: string;
  tag: string;
};

export type EncryptionKeySource = "configured" | "derived";

export type EncryptionKeyStatus =
  | { available: true; source: EncryptionKeySource }
  | { available: false; reason: "missing" | "invalid" };

type EncryptionEnv = Record<string, string | undefined>;

type KeyRing =
  | { ok: true; keys: { source: EncryptionKeySource; key: Buffer }[] }
  | { ok: false; reason: "missing" | "invalid" };

function present(value: string | undefined): string | null {
  return value && value.trim() !== "" ? value.trim() : null;
}

function keyRing(env: EncryptionEnv): KeyRing {
  const keys: { source: EncryptionKeySource; key: Buffer }[] = [];

  const configured = present(env.AI_ENCRYPTION_KEY);
  if (configured) {
    const key = Buffer.from(configured, "base64");
    if (key.length !== KEY_BYTES) return { ok: false, reason: "invalid" };
    keys.push({ source: "configured", key });
  }

  // Kept even when AI_ENCRYPTION_KEY is set, for decrypting secrets stored
  // before the operator configured it.
  const authSecret = env.BETTER_AUTH_SECRET;
  if (authSecret && authSecret.trim() !== "") {
    keys.push({
      source: "derived",
      key: deriveSubkeyBytes(authSecret, DERIVED_ENCRYPTION_KEY_PURPOSE),
    });
  }

  return keys.length > 0 ? { ok: true, keys } : { ok: false, reason: "missing" };
}

function requireKeys(env: EncryptionEnv) {
  const ring = keyRing(env);
  if (ring.ok) return ring.keys;
  if (ring.reason === "invalid") {
    throw new Error(
      "AI_ENCRYPTION_KEY must be a base64-encoded 32-byte key (e.g. `openssl rand -base64 32`). Fix it or remove it to use the key derived from BETTER_AUTH_SECRET.",
    );
  }
  throw new Error(
    "No encryption key for stored secrets: set BETTER_AUTH_SECRET (required for sign-in) or AI_ENCRYPTION_KEY (`openssl rand -base64 32`).",
  );
}

/** Which key encrypts new secrets, or why secrets cannot be stored. */
export function encryptionKeyStatus(
  env: EncryptionEnv = process.env,
): EncryptionKeyStatus {
  const ring = keyRing(env);
  if (!ring.ok) return { available: false, reason: ring.reason };
  return { available: true, source: ring.keys[0]!.source };
}

/** True when secrets can be stored and read (used to gate features). */
export function isEncryptionConfigured(): boolean {
  return encryptionKeyStatus().available;
}

export function encryptSecret(plaintext: string): EncryptedSecret {
  // The first key in the ring is the preferred one: configured, else derived.
  const key = requireKeys(process.env)[0]!.key;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_BYTES,
  });
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptSecret(secret: EncryptedSecret): string {
  const iv = Buffer.from(secret.iv, "base64");
  const tag = Buffer.from(secret.tag, "base64");
  // Reject truncated tags up front: GCM would otherwise accept a short tag and
  // weaken forgery resistance.
  if (iv.length !== IV_BYTES) {
    throw new Error("Encrypted secret has an invalid IV length.");
  }
  if (tag.length !== TAG_BYTES) {
    throw new Error("Encrypted secret has an invalid authentication tag length.");
  }
  const ciphertext = Buffer.from(secret.ciphertext, "base64");

  for (const { key } of requireKeys(process.env)) {
    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      // Authentication failed with this key: try the next one.
    }
  }

  throw new Error(
    "Encrypted secret could not be decrypted with any configured key (the key was changed or the value was tampered with).",
  );
}
