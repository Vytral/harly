import { beforeEach, describe, expect, it, vi } from "vitest";

const enforce = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: enforce }));

import {
  APPLY_EMAIL_LIMIT,
  enforceApplyThrottles,
  hashApplicantEmail,
} from "./throttle";

describe("enforceApplyThrottles", () => {
  beforeEach(() => enforce.mockReset());

  it("keys the recipient limit on a hash, case-insensitively, never the raw email", async () => {
    enforce.mockResolvedValue(undefined);
    await enforceApplyThrottles("ws", "job", "Victim@Example.com");
    const keys = enforce.mock.calls.map((c) => c[0] as string);
    expect(keys[0]).toBe(`public:apply:email:ws:${hashApplicantEmail("victim@example.com")}`);
    expect(keys.join(" ")).not.toMatch(/victim/i);
    expect(enforce.mock.calls[0]![1]).toMatchObject({ limit: APPLY_EMAIL_LIMIT });
    expect(keys[1]).toBe("public:apply:job:ws:job");
  });

  it("propagates a rate-limit rejection", async () => {
    enforce.mockRejectedValueOnce(new Error("rate_limited"));
    await expect(enforceApplyThrottles("ws", "job", "a@b.co")).rejects.toThrow("rate_limited");
  });
});
