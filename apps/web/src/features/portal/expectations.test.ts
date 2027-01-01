import { describe, expect, it } from "vitest";

import { calendarDay, expectedBy, stepEnteredAt } from "./expectations";

const at = (iso: string) => new Date(iso);

describe("expectedBy", () => {
  it("counts calendar days where the candidate is, across daylight saving", () => {
    // 23:30 in Madrid the night before the clocks go forward: 30 x 24 h would land a day late.
    const enteredAt = at("2026-03-28T22:30:00Z");
    const read = (now: string) => expectedBy({ enteredAt, days: 30, now: at(now), timeZone: "Europe/Madrid" });
    expect(read("2026-04-01T00:00:00Z").by).toBe("2026-04-27");
    // Autumn: 00:30 local, the day the clocks go back.
    expect(expectedBy({ enteredAt: at("2026-10-24T22:30:00Z"), days: 1, now: enteredAt, timeZone: "Europe/Madrid" }).by).toBe("2026-10-26");
  });

  it("gives each time zone its own date", () => {
    const enteredAt = at("2026-06-01T23:30:00Z");
    const by = (timeZone: string) => expectedBy({ enteredAt, days: 7, now: enteredAt, timeZone }).by;
    expect(by("America/Los_Angeles")).toBe("2026-06-08");
    expect(by("Pacific/Auckland")).toBe("2026-06-09");
  });

  it("is overdue only once the whole day has passed", () => {
    const read = (now: string) =>
      expectedBy({ enteredAt: at("2026-06-01T10:00:00Z"), days: 7, now: at(now), timeZone: "UTC" }).overdue;
    expect(read("2026-06-08T23:59:00Z")).toBe(false);
    expect(read("2026-06-09T00:00:00Z")).toBe(true);
    expect(calendarDay(at("2026-06-08T23:59:00Z"), "Asia/Tokyo")).toBe("2026-06-09");
  });
});

describe("stepEnteredAt", () => {
  // `x1` and `x2` read as the same step, `out` is an outcome stage.
  const shown: Record<string, string | null> = { a: "a", x1: "x", x2: "x", out: null };
  const entry = (toStageId: string, day: number) => ({ toStageId, createdAt: at(`2026-06-${String(day).padStart(2, "0")}T00:00:00Z`) });
  const since = (history: ReturnType<typeof entry>[], visibleStageId: string) =>
    stepEnteredAt({ history, visibleStageId, shownAs: (id) => shown[id] })?.getUTCDate() ?? null;

  it("is the first entry of the latest unbroken stay", () => {
    expect(since([entry("a", 1), entry("x1", 2), entry("x2", 4)], "x")).toBe(2);
    expect(since([entry("x1", 1), entry("a", 2), entry("x1", 5)], "x")).toBe(5);
  });

  it("does not restart after a rejection that was undone or is held back", () => {
    expect(since([entry("a", 1), entry("x1", 2), entry("out", 9), entry("x1", 10)], "x")).toBe(2);
    expect(since([entry("x1", 2), entry("out", 9)], "x")).toBe(2);
  });

  it("knows nothing when history does not end on the step", () => {
    expect(since([entry("a", 1)], "x")).toBeNull();
    expect(since([entry("x1", 1), entry("a", 2)], "x")).toBeNull();
    expect(since([], "x")).toBeNull();
  });
});
