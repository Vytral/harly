import { describe, expect, it } from "vitest";

import { applicationRejectSchema } from "@harly/validators";

import { rejectionDecisionSchema } from "@/features/rejection-reasons/shared";

import { REJECTION_EMAIL_DELAY_HOURS, rejectionEmailSendAt } from "./rejection-delay";

describe("rejection email delay", () => {
  it("is accepted identically by the dashboard schema and the public API schema", () => {
    for (const hours of [...REJECTION_EMAIL_DELAY_HOURS, 2, 48]) {
      const expected = (REJECTION_EMAIL_DELAY_HOURS as readonly number[]).includes(hours);
      expect(
        rejectionDecisionSchema.safeParse({ reasonCode: "other", sendEmail: true, emailDelayHours: hours }).success,
      ).toBe(expected);
      expect(applicationRejectSchema.safeParse({ emailDelayHours: hours }).success).toBe(expected);
    }
  });

  it("sends at once without a delay and holds the email otherwise", () => {
    const now = new Date("2030-01-01T00:00:00Z");
    expect(rejectionEmailSendAt(0, now)).toBeUndefined();
    expect(rejectionEmailSendAt(undefined, now)).toBeUndefined();
    expect(rejectionEmailSendAt(4, now)).toEqual(new Date("2030-01-01T04:00:00Z"));
  });
});
