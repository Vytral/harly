import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  buildMonthGrid,
  clampIso,
  endOfWeek,
  formatIsoDate,
  formatMonthYear,
  isWithinRange,
  moveFocusDate,
  parseIsoDate,
  startOfWeek,
  todayIso,
  weekdayNames,
} from "@/components/ui/date-picker";

describe("parseIsoDate", () => {
  it("reads YYYY-MM-DD with a 0-based month", () => {
    expect(parseIsoDate("2026-03-09")).toEqual({ year: 2026, month: 2, day: 9 });
  });

  it("rejects empty, malformed and impossible dates", () => {
    expect(parseIsoDate("")).toBeNull();
    expect(parseIsoDate(undefined)).toBeNull();
    expect(parseIsoDate("2026-3-9")).toBeNull();
    expect(parseIsoDate("2026-02-30")).toBeNull();
    expect(parseIsoDate("2026-13-01")).toBeNull();
    expect(parseIsoDate("2026-03-09T10:00")).toBeNull();
  });

  it("accepts leap days only in leap years", () => {
    expect(parseIsoDate("2028-02-29")).not.toBeNull();
    expect(parseIsoDate("2027-02-29")).toBeNull();
  });
});

describe("date arithmetic", () => {
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("adds months and clamps the day to the target month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-15", -3)).toBe("2025-12-15");
    expect(addMonths("2026-03-15", 12)).toBe("2027-03-15");
  });

  it("finds Monday-based week edges", () => {
    // 2026-03-11 is a Wednesday.
    expect(startOfWeek("2026-03-11")).toBe("2026-03-09");
    expect(endOfWeek("2026-03-11")).toBe("2026-03-15");
    // A Sunday belongs to the week that started the Monday before.
    expect(startOfWeek("2026-03-15")).toBe("2026-03-09");
  });
});

describe("buildMonthGrid", () => {
  it("returns six Monday-first weeks covering the month", () => {
    // March 2026 starts on a Sunday.
    const weeks = buildMonthGrid(2026, 2);
    expect(weeks).toHaveLength(6);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]![0]).toEqual({ iso: "2026-02-23", day: 23, inMonth: false });
    expect(weeks[0]![6]).toEqual({ iso: "2026-03-01", day: 1, inMonth: true });
    const inMonth = weeks.flat().filter((cell) => cell.inMonth);
    expect(inMonth).toHaveLength(31);
    expect(inMonth.at(-1)!.iso).toBe("2026-03-31");
  });

  it("starts on the 1st when the month begins on a Monday", () => {
    // June 2026 starts on a Monday.
    expect(buildMonthGrid(2026, 5)[0]![0]!.iso).toBe("2026-06-01");
  });

  it("supports a Sunday week start", () => {
    expect(buildMonthGrid(2026, 2, 0)[0]![0]!.iso).toBe("2026-03-01");
  });
});

describe("range helpers", () => {
  it("clamps and checks against optional bounds", () => {
    expect(clampIso("2026-01-01", "2026-02-01")).toBe("2026-02-01");
    expect(clampIso("2026-05-01", undefined, "2026-04-30")).toBe("2026-04-30");
    expect(clampIso("2026-03-01", "2026-02-01", "2026-04-30")).toBe("2026-03-01");
    expect(isWithinRange("2026-03-01")).toBe(true);
    expect(isWithinRange("2026-01-31", "2026-02-01")).toBe(false);
    expect(isWithinRange("2026-02-01", "2026-02-01", "2026-02-01")).toBe(true);
  });

  it("reads today from the local clock", () => {
    expect(todayIso(new Date(2026, 6, 4, 23, 59))).toBe("2026-07-04");
  });
});

describe("moveFocusDate", () => {
  it("maps grid keys to dates", () => {
    const from = "2026-03-11";
    expect(moveFocusDate(from, "ArrowLeft")).toBe("2026-03-10");
    expect(moveFocusDate(from, "ArrowRight")).toBe("2026-03-12");
    expect(moveFocusDate(from, "ArrowUp")).toBe("2026-03-04");
    expect(moveFocusDate(from, "ArrowDown")).toBe("2026-03-18");
    expect(moveFocusDate(from, "Home")).toBe("2026-03-09");
    expect(moveFocusDate(from, "End")).toBe("2026-03-15");
    expect(moveFocusDate(from, "PageUp")).toBe("2026-02-11");
    expect(moveFocusDate(from, "PageDown")).toBe("2026-04-11");
    expect(moveFocusDate(from, "PageUp", true)).toBe("2025-03-11");
    expect(moveFocusDate(from, "PageDown", true)).toBe("2027-03-11");
  });

  it("ignores other keys", () => {
    expect(moveFocusDate("2026-03-11", "Enter")).toBeNull();
    expect(moveFocusDate("2026-03-11", "a")).toBeNull();
  });
});

describe("locale formatting", () => {
  it("lists weekdays Monday first in the locale", () => {
    const en = weekdayNames("en-US");
    expect(en.map((day) => day.long)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);
    expect(en[0]!.short).toBe("Mon");
    expect(weekdayNames("de")[0]!.long).toBe("Montag");
  });

  it("formats the month heading and dates without a time-zone shift", () => {
    expect(formatMonthYear("en-US", 2026, 2)).toBe("March 2026");
    expect(formatMonthYear("es", 2026, 2)).toBe("marzo de 2026");
    expect(formatIsoDate("2026-03-01", "en-US")).toBe("Mar 1, 2026");
    expect(formatIsoDate("2026-03-01", "en-US", "full")).toBe("Sunday, March 1, 2026");
    expect(formatIsoDate("2026-03-01", "de")).toBe("01.03.2026");
  });

  it("returns unparseable input unchanged", () => {
    expect(formatIsoDate("someday", "en-US")).toBe("someday");
  });
});
