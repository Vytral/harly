import type { WeeklyAvailability } from "@harly/db";
import { describe, expect, it } from "vitest";

import { zonedParts } from "@/features/reports/window";

import { computeSlots, type SlotInput } from "./slots";
import { boundaryInstant, shiftDateKey } from "./time";

/** Half-hour starts for 30 minute meetings in the hours of one local date. */
function startsOn(zone: string, date: string, start: string, end: string): Date[] {
  const range = [{ start, end }];
  const weekly = Object.fromEntries(
    ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((day) => [
      day,
      range,
    ]),
  ) as WeeklyAvailability;
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const from = boundaryInstant(date, minutes(start), zone);
  const to = boundaryInstant(date, minutes(end), zone);
  const input: SlotInput = {
    window: { from, to },
    segments: [
      {
        durationMins: 30,
        bufferBeforeMins: 0,
        bufferAfterMins: 0,
        groups: [{ mode: "all", userIds: ["ana"], observerIds: [] }],
      },
    ],
    stepMins: 30,
    gridTimeZone: zone,
    calendarPolicy: "hold_back",
    candidateBusy: [],
    people: new Map([
      [
        "ana",
        {
          timeZone: zone,
          weekly,
          exceptions: [],
          busy: [],
          calendar: { status: "not_connected" },
          perDay: new Map(),
          perWeek: new Map(),
          maxPerDay: 99,
          maxPerWeek: null,
        },
      ],
    ]),
  };
  return computeSlots(input).slots.map((slot) => slot.startsAt);
}

const labels = (starts: Date[], zone: string) =>
  starts.map((start) => {
    const { hour, minute } = zonedParts(start, zone);
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  });

describe("clock changes", () => {
  // [zone, date, hours, starts, first UTC start]
  it.each([
    ["Europe/Madrid", "2027-03-28", "00:00", "06:00", 10, "2027-03-27T23:00"],
    ["Europe/Madrid", "2026-10-25", "00:00", "06:00", 14, "2026-10-24T22:00"],
    ["America/New_York", "2027-03-14", "00:00", "06:00", 10, "2027-03-14T05:00"],
    ["America/New_York", "2026-11-01", "00:00", "06:00", 14, "2026-11-01T04:00"],
    // Santiago skips and repeats the hour around midnight.
    ["America/Santiago", "2026-09-06", "00:00", "06:00", 10, "2026-09-06T04:00"],
    ["America/Santiago", "2027-04-03", "20:00", "24:00", 10, "2027-04-03T23:00"],
    // Lord Howe moves by half an hour.
    ["Australia/Lord_Howe", "2026-10-04", "00:00", "06:00", 11, "2026-10-03T13:30"],
    ["Australia/Lord_Howe", "2027-04-04", "00:00", "06:00", 13, "2027-04-03T13:00"],
    ["Pacific/Apia", "2020-09-27", "00:00", "06:00", 10, "2020-09-26T11:00"],
    ["Pacific/Apia", "2020-04-05", "00:00", "06:00", 14, "2020-04-04T10:00"],
    // No changes in India, on dates that change elsewhere.
    ["Asia/Kolkata", "2027-03-28", "00:00", "06:00", 12, "2027-03-27T18:30"],
    ["Asia/Kolkata", "2026-10-25", "00:00", "06:00", 12, "2026-10-24T18:30"],
  ])("%s on %s from %s to %s", (zone, date, start, end, count, first) => {
    const starts = startsOn(zone, date, start, end);
    expect(starts).toHaveLength(count);
    expect(starts[0].toISOString().slice(0, 16)).toBe(first);
    // Elapsed time is what counts: consecutive starts are 30 real minutes apart.
    expect(new Set(starts.slice(1).map((s, i) => s.getTime() - starts[i].getTime()))).toEqual(
      new Set([30 * 60_000]),
    );
  });

  it("never shows a skipped time and shows a repeated one twice", () => {
    const spring = labels(startsOn("Europe/Madrid", "2027-03-28", "01:00", "04:00"), "Europe/Madrid");
    expect(spring).toEqual(["01:00", "01:30", "03:00", "03:30"]);
    const autumn = labels(startsOn("Europe/Madrid", "2026-10-25", "01:00", "04:00"), "Europe/Madrid");
    expect(autumn).toEqual(["01:00", "01:30", "02:00", "02:30", "02:00", "02:30", "03:00", "03:30"]);
  });

  it("moves a skipped range edge to the first time that exists", () => {
    expect(boundaryInstant("2027-03-28", 150, "Europe/Madrid").toISOString()).toBe(
      "2027-03-28T01:00:00.000Z",
    );
    expect(labels(startsOn("Europe/Madrid", "2027-03-28", "02:30", "04:00"), "Europe/Madrid")).toEqual(
      ["03:00", "03:30"],
    );
  });

  it("has nothing on the day Samoa skipped", () => {
    expect(startsOn("Pacific/Apia", "2011-12-29", "09:00", "17:00")).toHaveLength(16);
    expect(startsOn("Pacific/Apia", "2011-12-30", "09:00", "17:00")).toHaveLength(0);
    expect(startsOn("Pacific/Apia", "2011-12-31", "09:00", "17:00")).toHaveLength(16);
    expect(shiftDateKey("2011-12-29", 1)).toBe("2011-12-30");
  });
});
