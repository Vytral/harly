import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  hasStoredWebhookSecret,
  isStrongWebhookSecret,
  resolveWebhookSecret,
  sealWebhookSecret,
} from "./webhook-secrets";

describe("webhook secret storage", () => {
  const previous = process.env.AI_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.AI_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  });
  afterAll(() => {
    process.env.AI_ENCRYPTION_KEY = previous;
  });

  const secret = "a-sufficiently-long-secret-value-123";

  it("round-trips an encrypted secret", () => {
    const sealed = sealWebhookSecret(secret);
    expect(sealed.ciphertext).not.toContain(secret);
    expect(resolveWebhookSecret({ plaintext: null, ...sealed })).toBe(secret);
  });

  it("prefers encrypted columns over legacy plaintext", () => {
    const sealed = sealWebhookSecret(secret);
    expect(resolveWebhookSecret({ plaintext: "legacy", ...sealed })).toBe(secret);
  });

  it("falls back to legacy plaintext when nothing is encrypted", () => {
    const none = { ciphertext: null, iv: null, tag: null };
    expect(resolveWebhookSecret({ plaintext: "legacy-secret", ...none })).toBe("legacy-secret");
    expect(hasStoredWebhookSecret({ plaintext: "legacy-secret", ...none })).toBe(true);
    expect(hasStoredWebhookSecret({ plaintext: null, ...none })).toBe(false);
  });

  it("fails closed when the ciphertext cannot be decrypted", () => {
    const sealed = sealWebhookSecret(secret);
    expect(
      resolveWebhookSecret({ plaintext: "legacy", ...sealed, tag: Buffer.alloc(16).toString("base64") }),
    ).toBeNull();
  });

  it("enforces a minimum length", () => {
    expect(isStrongWebhookSecret("short")).toBe(false);
    expect(isStrongWebhookSecret(secret)).toBe(true);
  });
});
