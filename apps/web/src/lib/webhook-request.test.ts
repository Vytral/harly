import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@harly/api";

const mocks = vi.hoisted(() => ({ enforce: vi.fn() }));

vi.mock("@/server/api/ratelimit", () => ({
  clientIp: () => "198.51.100.4",
  enforceRateLimit: mocks.enforce,
  rateLimitResultFromError: (error: unknown) =>
    error instanceof ApiError ? { limit: 1, remaining: 0, resetAt: Date.now() + 5_000 } : null,
}));

import { BodyTooLargeError, rateLimitWebhookIp, readBodyWithLimit } from "./webhook-request";

describe("readBodyWithLimit", () => {
  it("returns the body under the limit", async () => {
    const request = new Request("http://x.test", { method: "POST", body: "hello" });
    await expect(readBodyWithLimit(request, 100)).resolves.toBe("hello");
  });

  it("throws once the streamed body passes the limit", async () => {
    const request = new Request("http://x.test", { method: "POST", body: "x".repeat(50) });
    await expect(readBodyWithLimit(request, 10)).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});

describe("rateLimitWebhookIp", () => {
  it("passes through while under budget", async () => {
    mocks.enforce.mockResolvedValueOnce({ limit: 1, remaining: 0, resetAt: 0 });
    await expect(rateLimitWebhookIp(new Request("http://x.test"), "cal")).resolves.toBeNull();
    expect(mocks.enforce).toHaveBeenCalledWith("webhook:cal:198.51.100.4", expect.any(Object));
  });

  it("answers 429 with Retry-After when exhausted", async () => {
    mocks.enforce.mockRejectedValueOnce(new ApiError("rate_limited", "slow down"));
    const response = await rateLimitWebhookIp(new Request("http://x.test"), "cal");
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBeTruthy();
  });
});
