import { describe, expect, it } from "vitest";

import { calendarDayInTimeZone, endOfDayInTimeZone, startOfWorkDay } from "./dates";

describe("offer dates", () => {
  it("ends the day in the workspace timezone", () => {
    expect(endOfDayInTimeZone("2026-07-01", "UTC")?.toISOString()).toBe("2026-07-01T23:59:59.999Z");
    expect(endOfDayInTimeZone("2026-07-01", "America/Los_Angeles")?.toISOString()).toBe("2026-07-02T06:59:59.999Z");
    expect(endOfDayInTimeZone("2026-01-15", "Asia/Tokyo")?.toISOString()).toBe("2026-01-15T14:59:59.999Z");
  });

  it("falls back to UTC for an unknown zone and rejects malformed days", () => {
    expect(endOfDayInTimeZone("2026-07-01", "Not/AZone")?.toISOString()).toBe("2026-07-01T23:59:59.999Z");
    expect(endOfDayInTimeZone("07/01/2026", "UTC")).toBeNull();
  });

  it("reads the calendar day in a zone", () => {
    expect(calendarDayInTimeZone(new Date("2026-07-02T06:59:59.999Z"), "America/Los_Angeles")).toBe("2026-07-01");
  });

  it("stores a start day at noon UTC", () => {
    expect(startOfWorkDay("2026-07-01")?.toISOString()).toBe("2026-07-01T12:00:00.000Z");
  });
});
