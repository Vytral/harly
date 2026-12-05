import { describe, expect, it } from "vitest";

import { MAX_DELIVERY_ATTEMPTS, RETRY_DELAYS_MINUTES, retryDelayMinutes } from "./backoff";

describe("candidate email retry backoff", () => {
  it("waits longer after each failed attempt and spans hours, not minutes", () => {
    const delays = [1, 2, 3, 4, 5].map((attempts) => retryDelayMinutes(attempts));
    expect(delays).toEqual([1, 5, 30, 120, 360]);
    expect(RETRY_DELAYS_MINUTES.reduce((sum, minutes) => sum + minutes, 0)).toBeGreaterThanOrEqual(8 * 60);
  });

  it("gives up after the last scheduled retry", () => {
    expect(MAX_DELIVERY_ATTEMPTS).toBe(RETRY_DELAYS_MINUTES.length + 1);
    expect(retryDelayMinutes(MAX_DELIVERY_ATTEMPTS)).toBeNull();
    expect(retryDelayMinutes(MAX_DELIVERY_ATTEMPTS + 3)).toBeNull();
  });
});
