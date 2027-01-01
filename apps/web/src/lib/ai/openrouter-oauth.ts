import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { decryptSecret, encryptSecret } from "@/lib/crypto";

/**
 * OpenRouter "Connect" (OAuth PKCE) helpers. OpenRouter needs no client secret:
 * the app proves itself with a one-time `code_verifier`, and the exchange
 * returns a user-controlled API key billed to the connecting user's own
 * OpenRouter credits. See https://openrouter.ai/docs/guides/overview/auth/oauth
 */

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_KEY_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";
export const OPENROUTER_PKCE_COOKIE = "harly_openrouter_pkce";
export const OPENROUTER_PKCE_TTL_SECONDS = 10 * 60;
export const OPENROUTER_CALLBACK_PATH = "/api/integrations/openrouter/callback";

const MAX_KEY_LENGTH = 500;

export type PkcePair = { verifier: string; challenge: string };

/** RFC 7636: 32 random bytes -> 43-char base64url verifier, S256 challenge. */
export function generatePkcePair(): PkcePair {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: challengeFor(verifier) };
}

export function challengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildOpenRouterAuthUrl(input: {
  callbackUrl: string;
  challenge: string;
  state: string;
}): string {
  const url = new URL(OPENROUTER_AUTH_URL);
  url.searchParams.set("callback_url", input.callbackUrl);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", input.state);
  return url.toString();
}

export type PkceCookiePayload = {
  /** code_verifier */
  v: string;
  /** signed state string sent to OpenRouter */
  s: string;
  /** user id */
  u: string;
  /** workspace id */
  w: string;
  /** expiry, epoch ms */
  e: number;
};

/**
 * The verifier never leaves the server in clear text: it is sealed with the
 * workspace secret-encryption key into an httpOnly cookie, bound to the state,
 * user and workspace, so the cookie alone is useless to anyone else.
 */
export function sealPkceCookie(
  payload: Omit<PkceCookiePayload, "e">,
  now = Date.now(),
): string {
  const full: PkceCookiePayload = { ...payload, e: now + OPENROUTER_PKCE_TTL_SECONDS * 1000 };
  const sealed = encryptSecret(JSON.stringify(full));
  return [sealed.iv, sealed.tag, sealed.ciphertext].join(".");
}

export function openPkceCookie(
  value: string | undefined,
  now = Date.now(),
): PkceCookiePayload | null {
  if (!value) return null;
  const [iv, tag, ciphertext, extra] = value.split(".");
  if (!iv || !tag || !ciphertext || extra !== undefined) return null;
  try {
    const parsed = JSON.parse(decryptSecret({ iv, tag, ciphertext })) as Partial<PkceCookiePayload>;
    if (
      typeof parsed.v !== "string" ||
      typeof parsed.s !== "string" ||
      typeof parsed.u !== "string" ||
      typeof parsed.w !== "string" ||
      typeof parsed.e !== "number"
    ) {
      return null;
    }
    if (parsed.e < now) return null;
    return parsed as PkceCookiePayload;
  } catch {
    return null;
  }
}

export type ExchangeResult = { ok: true; key: string } | { ok: false };

/**
 * Redeems the authorization code. The destination is a fixed openrouter.ai URL
 * (never derived from input) and nothing from the response body other than the
 * key is read; failures are collapsed so no upstream detail can leak.
 */
export async function exchangeOpenRouterCode(
  input: { code: string; verifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ExchangeResult> {
  try {
    const res = await fetchImpl(OPENROUTER_KEY_EXCHANGE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: input.code,
        code_verifier: input.verifier,
        code_challenge_method: "S256",
      }),
      // workerd does not take "error". A redirect is not followed and, not
      // being a 2xx, counts as a failure.
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as { key?: unknown };
    const key = typeof data.key === "string" ? data.key.trim() : "";
    if (!key || key.length > MAX_KEY_LENGTH) return { ok: false };
    return { ok: true, key };
  } catch {
    return { ok: false };
  }
}
