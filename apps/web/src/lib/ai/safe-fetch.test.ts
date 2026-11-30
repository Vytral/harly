import { describe, expect, it, vi } from "vitest";

import { createSafeAiFetch } from "./safe-fetch";

describe("createSafeAiFetch", () => {
  it("pins through the SSRF-safe transport with redirects disabled", async () => {
    const transport = vi.fn(async () => new Response("ok"));
    const f = createSafeAiFetch({} as NodeJS.ProcessEnv, transport);
    await f("https://llm.example.com/v1/chat", { method: "POST", body: "{}" });
    const [url, init, allowPrivate] = transport.mock.calls[0] as unknown as [string, RequestInit, boolean];
    expect(url).toBe("https://llm.example.com/v1/chat");
    expect(init.redirect).toBe("manual");
    expect(init.method).toBe("POST");
    expect(allowPrivate).toBe(false);
  });

  it("allows private hosts only with HARLY_ALLOW_LOCAL_LLM=1", async () => {
    const transport = vi.fn(async () => new Response("ok"));
    const f = createSafeAiFetch({ HARLY_ALLOW_LOCAL_LLM: "1" } as unknown as NodeJS.ProcessEnv, transport);
    await f("http://localhost:11434/v1/chat");
    expect((transport.mock.calls[0] as unknown[])[2]).toBe(true);
  });

  it("blocks a private address with the real transport", async () => {
    const f = createSafeAiFetch({} as NodeJS.ProcessEnv);
    await expect(f("http://169.254.169.254/latest/meta-data")).rejects.toThrow(/blocked/);
  });
});
