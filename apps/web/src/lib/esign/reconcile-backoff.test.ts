import { describe, expect, it } from "vitest";

import { failureRetryDelayMs } from "./reconcile-backoff";

describe("failureRetryDelayMs", () => {
  it("doubles from one minute and caps at six hours", () => {
    expect(failureRetryDelayMs(1)).toBe(60_000);
    expect(failureRetryDelayMs(2)).toBe(120_000);
    expect(failureRetryDelayMs(5)).toBe(16 * 60_000);
    expect(failureRetryDelayMs(11)).toBe(6 * 60 * 60_000);
  });

  it("parks an envelope that keeps failing at one try a day", () => {
    expect(failureRetryDelayMs(12)).toBe(24 * 60 * 60_000);
    expect(failureRetryDelayMs(500)).toBe(24 * 60 * 60_000);
  });
});
