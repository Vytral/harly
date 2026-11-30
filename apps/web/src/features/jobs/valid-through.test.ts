import { describe, expect, it } from "vitest";

import {
  dateInputToValue,
  endOfLocalDay,
  isValidThroughPast,
  normalizeValidThrough,
  validThroughToDateInput,
} from "./valid-through";

describe("normalizeValidThrough", () => {
  it("keeps the job open through the end of the chosen day in the workspace zone", () => {
    const picked = dateInputToValue("2026-12-01")!;

    // 23:59:59.999 in Santiago (UTC-3 in December) is already the next day in UTC.
    expect(normalizeValidThrough(picked, "America/Santiago")?.toISOString()).toBe(
      "2026-12-02T02:59:59.999Z",
    );
    expect(normalizeValidThrough(picked, "UTC")?.toISOString()).toBe("2026-12-01T23:59:59.999Z");
    expect(normalizeValidThrough(picked, "Asia/Tokyo")?.toISOString()).toBe(
      "2026-12-01T14:59:59.999Z",
    );
  });

  it("falls back to UTC for a missing or unknown zone", () => {
    const picked = dateInputToValue("2026-12-01")!;
    expect(normalizeValidThrough(picked, null)?.toISOString()).toBe("2026-12-01T23:59:59.999Z");
    expect(normalizeValidThrough(picked, "Not/AZone")?.toISOString()).toBe(
      "2026-12-01T23:59:59.999Z",
    );
  });

  it("is idempotent: an already normalised instant is left alone", () => {
    const once = normalizeValidThrough(dateInputToValue("2026-12-01")!, "America/Santiago");
    expect(normalizeValidThrough(once, "America/Santiago")?.toISOString()).toBe(once?.toISOString());
  });

  it("passes null and undefined through, so a cleared date stays cleared", () => {
    expect(normalizeValidThrough(null, "UTC")).toBeNull();
    expect(normalizeValidThrough(undefined, "UTC")).toBeUndefined();
  });

  it("copes with the day a zone changes its clocks", () => {
    // America/Santiago moved clocks forward on 2026-09-06.
    const end = endOfLocalDay({ year: 2026, month: 9, day: 6 }, "America/Santiago");
    expect(validThroughToDateInput(end, "America/Santiago")).toBe("2026-09-06");
  });
});

describe("validThroughToDateInput", () => {
  it("shows the same day the recruiter picked, in the workspace zone", () => {
    const stored = normalizeValidThrough(dateInputToValue("2026-12-01")!, "America/Santiago");
    expect(validThroughToDateInput(stored, "America/Santiago")).toBe("2026-12-01");
    // Reading it in UTC would show the next day: the bug the zone prevents.
    expect(validThroughToDateInput(stored, "UTC")).toBe("2026-12-02");
  });

  it("is empty without a date", () => {
    expect(validThroughToDateInput(null, "UTC")).toBe("");
  });
});

describe("dateInputToValue", () => {
  it("parses only YYYY-MM-DD", () => {
    expect(dateInputToValue("2026-12-01")?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(dateInputToValue("12/01/2026")).toBeNull();
    expect(dateInputToValue("")).toBeNull();
  });
});

describe("isValidThroughPast", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  it("is past only once the closing instant is behind us", () => {
    expect(isValidThroughPast(new Date("2026-06-01T11:59:59.999Z"), now)).toBe(true);
    expect(isValidThroughPast(new Date("2026-06-01T12:00:00.001Z"), now)).toBe(false);
    expect(isValidThroughPast(null, now)).toBe(false);
  });

  it("does not treat today as past once normalised to the end of the day", () => {
    const today = normalizeValidThrough(dateInputToValue("2026-06-01")!, "UTC");
    expect(isValidThroughPast(today, now)).toBe(false);
  });
});
