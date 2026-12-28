import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/auth/cookies", () => ({ getSessionCookie: () => null }));

describe("proxy matcher", () => {
  it("runs on route parameters that end like an image, and on headers the proxy owns", async () => {
    // Next provides this global in its own runtime; its test helper expects it.
    vi.stubGlobal("AsyncLocalStorage", AsyncLocalStorage);
    const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server");
    const { config } = await import("./proxy");
    const matches = (url: string, headers?: Record<string, string>) =>
      unstable_doesMiddlewareMatch({ config, url, headers });

    expect(matches("/logo.png")).toBe(false);
    expect(matches("/uploads/workspaces/w/images/logo.png")).toBe(false);
    expect(matches("/api/documents/doc-1/versions/1.png")).toBe(true);
    expect(matches("/logo.png", { "next-action": "abc" })).toBe(true);
    expect(matches("/logo.png", { "x-harly-setup-waiver": "1" })).toBe(true);
  });
});
