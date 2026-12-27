import { describe, expect, it } from "vitest";

import {
  availabilityInputSchema,
  dayProblem,
  defaultHoursInputSchema,
  defaultWeek,
  emptyWeek,
  resolveHours,
  resolveTimeZone,
} from "./availability-shared";

const week = (start: string, end: string) => ({ ...emptyWeek(), monday: [{ start, end }] });

describe("resolveHours", () => {
  const own = week("10:00", "11:00");
  const profile = week("11:00", "12:00");
  const workspace = week("12:00", "13:00");

  it("takes own, then profile, then workspace, then Monday to Friday", () => {
    expect(resolveHours({ own, profile, workspace })).toEqual({ weekly: own, source: "own" });
    expect(resolveHours({ own: null, profile, workspace })).toEqual({ weekly: profile, source: "profile" });
    expect(resolveHours({ own: null, profile: null, workspace })).toEqual({ weekly: workspace, source: "workspace" });
    expect(resolveHours({ own: null, profile: null, workspace: null })).toEqual({
      weekly: defaultWeek(),
      source: "default",
    });
  });

  it("keeps own hours with every day off, but not an empty profile week", () => {
    expect(resolveHours({ own: emptyWeek(), profile, workspace }).source).toBe("own");
    expect(resolveHours({ own: null, profile: emptyWeek(), workspace }).source).toBe("workspace");
  });

  it("skips stored values the engine could not read", () => {
    const broken = { ...emptyWeek(), monday: [{ start: "9am", end: "17:00" }] };
    expect(resolveHours({ own: broken, profile: { monday: [] }, workspace }).source).toBe("workspace");
  });
});

describe("resolveTimeZone", () => {
  it("takes own, then profile, then workspace, then UTC, skipping unknown names", () => {
    const all = { own: "Asia/Kolkata", profile: "Europe/Madrid", workspace: "America/New_York" };
    expect(resolveTimeZone(all)).toEqual({ timeZone: "Asia/Kolkata", source: "own" });
    expect(resolveTimeZone({ ...all, own: null })).toEqual({ timeZone: "Europe/Madrid", source: "profile" });
    expect(resolveTimeZone({ ...all, own: null, profile: "Madrid time" })).toEqual({
      timeZone: "America/New_York",
      source: "workspace",
    });
    expect(resolveTimeZone({ own: null, profile: "", workspace: null })).toEqual({
      timeZone: "UTC",
      source: "utc",
    });
  });
});

describe("validation", () => {
  const input = {
    version: "v",
    timeZone: null,
    weekly: null,
    maxPerDay: null,
    maxPerWeek: null,
    exceptions: [],
  };
  const ok = (patch: object) => availabilityInputSchema.safeParse({ ...input, ...patch }).success;
  const exception = {
    dateFrom: "2027-03-01",
    dateTo: "2027-03-02",
    kind: "off",
    startMinute: null,
    endMinute: null,
    note: null,
  };

  it("accepts overnight ranges and writes midnight as 24:00", () => {
    const parsed = availabilityInputSchema.parse({ ...input, weekly: week("22:00", "00:00") });
    expect(parsed.weekly?.monday).toEqual([{ start: "22:00", end: "24:00" }]);
    expect(ok({ weekly: week("22:00", "02:00") })).toBe(true);
  });

  it("refuses empty, overlapping and malformed ranges", () => {
    expect(dayProblem([{ start: "09:00", end: "09:00" }])).toBe("empty_range");
    expect(dayProblem([{ start: "22:00", end: "02:00" }, { start: "23:00", end: "23:30" }])).toBe("overlap");
    expect(dayProblem([{ start: "09:00", end: "12:00" }, { start: "12:00", end: "13:00" }])).toBeNull();
    expect(ok({ weekly: week("24:00", "02:00") })).toBe(false);
    expect(ok({ weekly: week("09:00", "25:00") })).toBe(false);
    expect(ok({ weekly: { monday: [] } })).toBe(false);
  });

  it("bounds limits, zones and exceptions", () => {
    expect(ok({ maxPerDay: 0 })).toBe(false);
    expect(ok({ maxPerWeek: 101 })).toBe(false);
    expect(ok({ timeZone: "Mars/Olympus" })).toBe(false);
    expect(ok({ exceptions: [exception] })).toBe(true);
    expect(ok({ exceptions: [{ ...exception, dateTo: "2027-02-28" }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, dateFrom: "2027-02-30" }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, dateTo: "2028-03-02" }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, kind: "extra" }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, startMinute: 600 }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, startMinute: 600, endMinute: 600 }] })).toBe(false);
    expect(ok({ exceptions: [{ ...exception, note: "x".repeat(201) }] })).toBe(false);
    expect(ok({ exceptions: Array(101).fill(exception) })).toBe(false);
    expect(ok({ userId: "someone" })).toBe(false);
  });

  it("requires at least one day for the workspace default", () => {
    expect(defaultHoursInputSchema.safeParse({ version: "v", weekly: emptyWeek() }).success).toBe(false);
    expect(defaultHoursInputSchema.safeParse({ version: "v", weekly: null }).success).toBe(true);
  });
});
