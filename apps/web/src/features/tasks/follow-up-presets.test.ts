import { describe, expect, it } from "vitest";

import { followUpPresetDate } from "./follow-up-presets";

describe("follow-up presets", () => {
  it("counts calendar days across clock changes, months and years", () => {
    // Europe springs forward on 28 March 2027 and falls back on 31 October 2027.
    expect(followUpPresetDate("tomorrow", "2027-03-27")).toBe("2027-03-28");
    expect(followUpPresetDate("tomorrow", "2027-10-31")).toBe("2027-11-01");
    expect(followUpPresetDate("inThreeDays", "2026-12-30")).toBe("2027-01-02");
  });

  it("means the Monday of the next week, from any weekday", () => {
    for (const today of ["2027-01-04", "2027-01-07", "2027-01-10"]) {
      expect(followUpPresetDate("nextWeek", today)).toBe("2027-01-11");
    }
  });
});
