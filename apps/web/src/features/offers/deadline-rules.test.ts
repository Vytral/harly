import { describe, expect, it } from "vitest";

import { isCandidateReminderDue } from "./deadline-rules";

const DAY = 24 * 3_600_000;
const now = new Date("2026-06-10T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const policy = { cadenceDays: 3, maxReminders: 3 };

describe("isCandidateReminderDue", () => {
  const base = { now, sentAt: ago(4), lastReminderAt: null, reminderCount: 0, expiresAt: null, policy };

  it("sends the first reminder one cadence after the offer went out", () => {
    expect(isCandidateReminderDue(base)).toBe(true);
    expect(isCandidateReminderDue({ ...base, sentAt: ago(2) })).toBe(false);
  });

  it("measures later reminders from the previous one", () => {
    expect(isCandidateReminderDue({ ...base, lastReminderAt: ago(1), reminderCount: 1 })).toBe(false);
    expect(isCandidateReminderDue({ ...base, lastReminderAt: ago(3), reminderCount: 1 })).toBe(true);
  });

  it("stops at the maximum, with a cadence of zero, or after the deadline", () => {
    expect(isCandidateReminderDue({ ...base, reminderCount: 3 })).toBe(false);
    expect(isCandidateReminderDue({ ...base, policy: { cadenceDays: 0, maxReminders: 3 } })).toBe(false);
    expect(isCandidateReminderDue({ ...base, expiresAt: ago(0.1) })).toBe(false);
    expect(isCandidateReminderDue({ ...base, expiresAt: new Date(now.getTime() + DAY) })).toBe(true);
  });

  it("never reminds an offer that has no send time", () => {
    expect(isCandidateReminderDue({ ...base, sentAt: null })).toBe(false);
  });
});
