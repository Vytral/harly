import { describe, expect, it } from "vitest";

import {
  REJECTION_EMAIL_DELAY_HOURS,
  isRejectionEmailDelay,
  rejectionEmailSendAt,
} from "./rejection-delay";

describe("rejection email delay", () => {
  const now = new Date("2026-03-01T10:00:00.000Z");

  it("sends at once for no delay", () => {
    expect(rejectionEmailSendAt(0, now)).toBeUndefined();
    expect(rejectionEmailSendAt(undefined, now)).toBeUndefined();
    expect(rejectionEmailSendAt(-3, now)).toBeUndefined();
  });

  it("holds the email for the chosen number of hours", () => {
    expect(rejectionEmailSendAt(1, now)?.toISOString()).toBe("2026-03-01T11:00:00.000Z");
    expect(rejectionEmailSendAt(24, now)?.toISOString()).toBe("2026-03-02T10:00:00.000Z");
  });

  it("accepts only the offered delays", () => {
    for (const hours of REJECTION_EMAIL_DELAY_HOURS) expect(isRejectionEmailDelay(hours)).toBe(true);
    expect(isRejectionEmailDelay(5)).toBe(false);
    expect(isRejectionEmailDelay("1")).toBe(false);
  });
});
