import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/crypto", async () => {
  const { createCipheriv, createDecipheriv, randomBytes } = await import("node:crypto");
  const key = randomBytes(32);
  return {
    encryptSecret: (plain: string) => {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
      return {
        iv: iv.toString("base64"),
        tag: c.getAuthTag().toString("base64"),
        ciphertext: ct.toString("base64"),
      };
    },
    decryptSecret: (s: { iv: string; tag: string; ciphertext: string }) => {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(s.iv, "base64"));
      d.setAuthTag(Buffer.from(s.tag, "base64"));
      return Buffer.concat([
        d.update(Buffer.from(s.ciphertext, "base64")),
        d.final(),
      ]).toString("utf8");
    },
  };
});

import { createHash } from "node:crypto";

import {
  OPENROUTER_KEY_EXCHANGE_URL,
  buildOpenRouterAuthUrl,
  challengeFor,
  exchangeOpenRouterCode,
  generatePkcePair,
  openPkceCookie,
  sealPkceCookie,
} from "./openrouter-oauth";

describe("generatePkcePair", () => {
  it("creates an RFC 7636 verifier and S256 challenge", () => {
    const { verifier, challenge } = generatePkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(challenge).not.toContain("=");
  });

  it("matches the RFC 7636 appendix B vector", () => {
    expect(challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("never repeats", () => {
    expect(generatePkcePair().verifier).not.toBe(generatePkcePair().verifier);
  });
});

describe("buildOpenRouterAuthUrl", () => {
  it("builds the documented authorization URL", () => {
    const url = new URL(
      buildOpenRouterAuthUrl({
        callbackUrl: "https://ats.example.test/api/integrations/openrouter/callback",
        challenge: "chal",
        state: "st",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
    expect(url.searchParams.get("callback_url")).toBe(
      "https://ats.example.test/api/integrations/openrouter/callback",
    );
    expect(url.searchParams.get("code_challenge")).toBe("chal");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st");
  });
});

describe("PKCE cookie", () => {
  const base = { v: "verifier", s: "state", u: "user-1", w: "ws-1" };

  it("round-trips and does not expose the verifier", () => {
    const sealed = sealPkceCookie(base, 1_000);
    expect(sealed).not.toContain("verifier");
    expect(openPkceCookie(sealed, 2_000)).toMatchObject(base);
  });

  it("expires after ten minutes", () => {
    const sealed = sealPkceCookie(base, 1_000);
    expect(openPkceCookie(sealed, 1_000 + 10 * 60 * 1000 + 1)).toBeNull();
  });

  it("rejects missing, malformed and tampered values", () => {
    const sealed = sealPkceCookie(base);
    const [iv, tag, ct] = sealed.split(".");
    expect(openPkceCookie(undefined)).toBeNull();
    expect(openPkceCookie("garbage")).toBeNull();
    expect(openPkceCookie(`${iv}.${tag}.${ct}.x`)).toBeNull();
    const flipped = Buffer.from(ct!, "base64");
    flipped[0] = flipped[0]! ^ 1;
    expect(openPkceCookie(`${iv}.${tag}.${flipped.toString("base64")}`)).toBeNull();
  });
});

describe("exchangeOpenRouterCode", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("posts code, verifier and method to openrouter.ai and returns the key", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ key: " sk-or-test-123 " })));
    const result = await exchangeOpenRouterCode(
      { code: "code-1", verifier: "ver-1" },
      fetchMock as unknown as typeof fetch,
    );
    expect(result).toEqual({ ok: true, key: "sk-or-test-123" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(OPENROUTER_KEY_EXCHANGE_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      code: "code-1",
      code_verifier: "ver-1",
      code_challenge_method: "S256",
    });
  });

  it.each([
    ["HTTP error", () => new Response("{}", { status: 403 })],
    ["missing key", () => new Response(JSON.stringify({}))],
    ["non-string key", () => new Response(JSON.stringify({ key: 5 }))],
    ["oversized key", () => new Response(JSON.stringify({ key: "k".repeat(501) }))],
    ["invalid JSON", () => new Response("nope")],
  ])("fails closed on %s", async (_n, make) => {
    fetchMock.mockResolvedValue(make());
    expect(
      await exchangeOpenRouterCode({ code: "c", verifier: "v" }, fetchMock as unknown as typeof fetch),
    ).toEqual({ ok: false });
  });

  it("fails closed when the request throws", async () => {
    fetchMock.mockImplementation(() => {
      throw new Error("sk-or-leaky network failure");
    });
    expect(
      await exchangeOpenRouterCode({ code: "c", verifier: "v" }, fetchMock as unknown as typeof fetch),
    ).toEqual({ ok: false });
  });
});
