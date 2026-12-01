import "server-only";

/**
 * Authenticated encryption for secrets at rest (AI provider keys, mailbox and
 * SMTP credentials, integration tokens, webhook secrets). One implementation,
 * shared with the auth package: see `packages/auth/src/crypto-adapter.ts` for
 * the key ring (AI_ENCRYPTION_KEY first, then a key derived from
 * BETTER_AUTH_SECRET).
 */
export {
  DERIVED_ENCRYPTION_KEY_PURPOSE,
  decryptSecret,
  encryptSecret,
  encryptionKeyStatus,
  isEncryptionConfigured,
  type EncryptedSecret,
  type EncryptionKeySource,
  type EncryptionKeyStatus,
} from "@harly/auth/crypto";
