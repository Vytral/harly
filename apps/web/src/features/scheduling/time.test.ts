import { describe, expect, it } from "vitest";

import { countBookings, loadRange, shiftDateKey, weekKey } from "./time";

describe("scheduling calendar math", () => {
  it("moves across months and years", () => {
    expect(shiftDateKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDateKey("2028-03-01", -1)).toBe("2028-02-29");
    expect(() => shiftDateKey("2027-1-1", 1)).toThrow(RangeError);
  });

  it("names a week after its Monday", () => {
    expect(weekKey("2027-01-04")).toBe("2027-01-04");
    expect(weekKey("2027-01-10")).toBe("2027-01-04");
    expect(weekKey("2027-01-03")).toBe("2026-12-28");
  });

  it("counts interviews per local day and week", () => {
    const starts = [new Date("2027-01-04T03:00:00Z"), new Date("2027-01-04T15:00:00Z")];
    const counts = countBookings(starts, "America/New_York");
    expect([...counts.perDay]).toEqual([
      ["2027-01-03", 1],
      ["2027-01-04", 1],
    ]);
    expect([...counts.perWeek]).toEqual([
      ["2026-12-28", 1],
      ["2027-01-04", 1],
    ]);
  });

  it("loads enough around a window for whole weeks", () => {
    const range = loadRange({ from: new Date("2027-01-10Z"), to: new Date("2027-01-11Z") });
    expect([range.from.toISOString(), range.to.toISOString()]).toEqual([
      "2027-01-02T00:00:00.000Z",
      "2027-01-19T00:00:00.000Z",
    ]);
  });
});
