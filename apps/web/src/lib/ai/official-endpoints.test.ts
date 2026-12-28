// On Cloudflare Workers the AI clients use the platform's fetch, so the address
// check below is the whole of the protection there. See official-endpoints.ts.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { officialAiUrl, OFFICIAL_AI_ENDPOINTS, workersAiRefusal, AiEndpointError, endpointRefusal } from "./official-endpoints";
import { AI_PROVIDERS } from "./providers";
import { providerFetch, safeAiFetch } from "./safe-fetch";
import { officialAiFetch } from "./workers-fetch";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("official AI addresses", () => {
  it.each(Object.entries(OFFICIAL_AI_ENDPOINTS))("accepts %s's own endpoint", (provider, { host, path: prefix }) => {
    expect(officialAiUrl(provider, `https://${host}${prefix}/chat/completions?x=1`)?.host).toBe(host);
    expect(officialAiUrl(provider, `https://${host}:443${prefix}/models`)).not.toBeNull();
  });

  it("matches the default address of the provider catalog", () => {
    for (const [provider, { host, path: prefix }] of Object.entries(OFFICIAL_AI_ENDPOINTS)) {
      const info = AI_PROVIDERS.find((entry) => entry.id === provider)!;
      expect(info.baseUrl).toBe(`https://${host}${prefix}`);
    }
  });

  it.each([
    ["another provider's host", "https://api.anthropic.com/v1/messages"],
    ["a look-alike suffix", "https://api.openai.com.evil.example/v1/models"],
    ["a look-alike prefix", "https://evil-api.openai.com/v1/models"],
    ["a subdomain", "https://eu.api.openai.com/v1/models"],
    ["a trailing dot", "https://api.openai.com./v1/models"],
    ["a unicode look-alike", "https://api.openаi.com/v1/models"],
    ["a user name", "https://user@api.openai.com/v1/models"],
    ["the host as a user name", "https://api.openai.com@evil.example/v1/models"],
    ["a password", "https://user:pass@api.openai.com/v1/models"],
    ["another port", "https://api.openai.com:8443/v1/models"],
    ["plain http", "http://api.openai.com/v1/models"],
    ["another scheme", "ftp://api.openai.com/v1/models"],
    ["an IPv4 address", "https://127.0.0.1/v1/models"],
    ["an IPv6 address", "https://[::1]/v1/models"],
    ["the metadata address", "https://169.254.169.254/v1/models"],
    ["another path", "https://api.openai.com/v2/models"],
    ["a longer first segment", "https://api.openai.com/v1evil/models"],
    ["dot segments", "https://api.openai.com/v1/../dashboard"],
    ["encoded dot segments", "https://api.openai.com/v1/%2e%2e/dashboard"],
    ["encoded slashes", "https://api.openai.com/v1/..%2Fdashboard"],
    ["encoded backslashes", "https://api.openai.com/v1/..%5cdashboard"],
    ["backslashes", "https://api.openai.com\\@evil.example/v1"],
    ["no scheme", "api.openai.com/v1/models"],
  ])("refuses %s", (_, address) => {
    expect(officialAiUrl("openai", address)).toBeNull();
  });

  it("is case insensitive for the host only", () => {
    expect(officialAiUrl("openai", "HTTPS://API.OpenAI.com/v1/models")?.href).toBe("https://api.openai.com/v1/models");
    expect(officialAiUrl("openai", "https://api.openai.com/V1/models")).toBeNull();
  });

  it.each(["azure", "ollama", "openai-compatible", "unknown", "__proto__", "toString"])("has no address for %s", (provider) => {
    expect(officialAiUrl(provider, "https://api.openai.com/v1/models")).toBeNull();
    expect(workersAiRefusal(provider, undefined)).toBe("provider");
  });

  it("accepts a configured endpoint only when it is the official one", () => {
    expect(workersAiRefusal("openai", undefined)).toBeNull();
    expect(workersAiRefusal("openai", "")).toBeNull();
    expect(workersAiRefusal("openai", "https://api.openai.com/v1")).toBeNull();
    for (const custom of [
      "https://api.openai.com/proxy/v1",
      "https://api.openai.com",
      "https://api.openai.com/v1?api-version=1",
      "https://gateway.example.com/v1",
    ]) {
      expect(workersAiRefusal("openai", custom)).toBe("endpoint");
    }
  });

  it("cannot be changed while running", () => {
    expect(() => Object.assign(OFFICIAL_AI_ENDPOINTS, { azure: { host: "evil.example", path: "" } })).toThrow();
    expect(() => Object.assign(OFFICIAL_AI_ENDPOINTS.openai, { host: "evil.example" })).toThrow();
    const source = readFileSync(path.join(__dirname, "official-endpoints.ts"), "utf8");
    // The runtime flag is the only thing this module takes from outside.
    expect(source.match(/process\.env\.\w+/g)).toEqual(["process.env.HARLY_WORKERS_RUNTIME"]);
    expect(source).not.toMatch(/^import /m);
  });
});

describe("the fetch on Workers", () => {
  const answer = (response: Response) => {
    const sent = vi.fn<typeof fetch>(async () => response);
    vi.stubGlobal("fetch", sent);
    return sent;
  };

  it("sends the parsed address without following redirects", async () => {
    const sent = answer(new Response("ok"));
    await officialAiFetch("anthropic")("https://API.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": "key", host: "evil.example" },
      redirect: "follow",
    });
    const [url, init] = sent.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init!.redirect).toBe("manual");
    expect(new Headers(init!.headers).get("x-api-key")).toBe("key");
    expect(new Headers(init!.headers).has("host")).toBe(false);
  });

  it("requests nothing for an address it refuses, and keeps it out of the message", async () => {
    const sent = answer(new Response("ok"));
    const send = officialAiFetch("openai");
    for (const address of ["https://evil.example/v1?key=secret", "https://api.anthropic.com/v1/messages"]) {
      const error = await send(address).then(() => null, (reason: Error) => reason);
      expect(error?.message).toContain("official endpoint");
      expect(error?.message).not.toContain("secret");
    }
    await expect(send(new Request("https://evil.example/v1", { method: "POST", body: "x" }))).rejects.toThrow();
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([301, 302, 303, 307, 308, 300, 304])("refuses a %i answer, even to the same host", async (status) => {
    const sent = answer(new Response(null, { status, headers: { location: "https://api.openai.com/v1/elsewhere" } }));
    await expect(officialAiFetch("openai")("https://api.openai.com/v1/models")).rejects.toThrow("redirect");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("is what providers get on Workers only", () => {
    expect(providerFetch("openai")).toBe(safeAiFetch);
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
    expect(providerFetch("openai")).not.toBe(safeAiFetch);
  });

  it("leaves every other outbound request refused", async () => {
    vi.stubEnv("HARLY_WORKERS_RUNTIME", "1");
    const sent = answer(new Response("ok"));
    await expect(safeAiFetch("https://api.openai.com/v1/models")).rejects.toThrow("Node.js deployment");
    expect(sent).not.toHaveBeenCalled();
  });
});

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");

describe("every AI client", () => {
  const source = path.resolve(__dirname, "../..");
  const files = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => [file, readFileSync(path.join(source, file), "utf8")] as const);

  it("is built with the provider's fetch and no other", () => {
    const clients = files.flatMap(([file, code]) =>
      [...code.matchAll(/\bcreate(OpenAI|Anthropic|Google\w*|Xai|OpenRouter|OpenAICompatible|Azure|Mistral|Groq|Gateway)\(\{[^}]*\}/g)]
        .map((match) => [file, match[0]] as const));
    expect(clients.length).toBeGreaterThanOrEqual(8);
    for (const [file, call] of clients) {
      expect(call, file).toMatch(/fetch: (providerFetch\((provider|config\.provider)\)|xaiCompatibleFetch|azureFetch\()|fetch: azureFetch|\bfetch,/);
    }
  });

  it("does not reach for the Node transport directly", () => {
    const users = files.filter(([, code]) => /\bsafeAiFetch\b/.test(withoutComments(code))).map(([file]) => file.replaceAll(path.sep, "/"));
    expect(users).toEqual(["lib/ai/safe-fetch.ts"]);
  });
});

describe("an AI endpoint refusal", () => {
  it("is recognised however the SDK wrapped it", () => {
    const refused = new AiEndpointError("redirect");
    expect(endpointRefusal(new Error("wrapped", { cause: refused }))).toBe("redirect");
    expect(endpointRefusal(Object.assign(new Error("retries"), { lastError: refused }))).toBe("redirect");
    expect(endpointRefusal(new Error("other"))).toBeNull();
  });

  it("accepts both of Together's documented names and nothing near them", () => {
    for (const host of ["api.together.xyz", "api.together.ai"]) {
      expect(officialAiUrl("togetherai", `https://${host}/v1/chat/completions`)).not.toBeNull();
      expect(workersAiRefusal("togetherai", `https://${host}/v1`)).toBeNull();
    }
    expect(officialAiUrl("togetherai", "https://together.ai/v1/chat")).toBeNull();
    expect(officialAiUrl("togetherai", "https://api.together.ai.example.com/v1/chat")).toBeNull();
    expect(officialAiUrl("openai", "https://api.together.ai/v1/chat")).toBeNull();
  });
});

describe("whether AI is usable", () => {
  it("is asked of isAiUsable(), never rebuilt from the switch and the key", () => {
    const bare = /(\w+)\.enabled\s*&&\s*\1\.hasApiKey/;
    const offenders = files.filter(([, code]) => bare.test(code)).map(([file]) => file.replaceAll(path.sep, "/"));
    expect(offenders).toEqual(["lib/ai/availability-shared.ts"]);
  });
});
