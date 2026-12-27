import type { WeeklyAvailability } from "@harly/db";
import { describe, expect, it } from "vitest";

import type { BookingGroup } from "./rules";
import {
  candidateSlots,
  checkSlot,
  computeSlots,
  explainAvailability,
  type AvailabilityException,
  type SlotInput,
  type SlotPerson,
} from "./slots";
import { countBookings } from "./time";

type Ranges = [start: string, end: string][];

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

function week(ranges: Ranges, days: readonly (typeof DAYS)[number][] = DAYS): WeeklyAvailability {
  return Object.fromEntries(
    DAYS.map((day) => [
      day,
      days.includes(day) ? ranges.map(([start, end]) => ({ start, end })) : [],
    ]),
  ) as WeeklyAvailability;
}

function person(overrides: Partial<SlotPerson> = {}): SlotPerson {
  return {
    timeZone: "UTC",
    weekly: week([["09:00", "12:00"]]),
    exceptions: [],
    busy: [],
    calendar: { status: "not_connected" },
    perDay: new Map(),
    perWeek: new Map(),
    maxPerDay: 4,
    maxPerWeek: null,
    ...overrides,
  };
}

// 2027-01-04 is a Monday.
const at = (value: string) => new Date(value.length === 5 ? `2027-01-04T${value}:00Z` : value);
const block = (start: string, end: string) => ({ start: at(start), end: at(end) });

const all = (...userIds: string[]): BookingGroup => ({ mode: "all", userIds, observerIds: [] });
const one = (...userIds: string[]): BookingGroup => ({ mode: "one", userIds, observerIds: [] });

function input(
  options: {
    people?: Record<string, SlotPerson>;
    groups?: BookingGroup[];
    duration?: number;
    before?: number;
    after?: number;
  } & Partial<Omit<SlotInput, "people" | "segments">> = {},
): SlotInput {
  const { people = { ana: person() }, groups, duration = 60, before = 0, after = 0, ...rest } = options;
  return {
    window: { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-05T00:00:00Z") },
    stepMins: 30,
    gridTimeZone: "UTC",
    calendarPolicy: "hold_back",
    candidateBusy: [],
    ...rest,
    people: new Map(Object.entries(people)),
    segments: [
      {
        durationMins: duration,
        bufferBeforeMins: before,
        bufferAfterMins: after,
        groups: groups ?? [all(...Object.keys(people))],
      },
    ],
  };
}

const clock = (value: SlotInput) =>
  computeSlots(value).slots.map((slot) => slot.startsAt.toISOString().slice(11, 16));

const withBusy = (...busy: SlotPerson["busy"][number][]) => input({ people: { ana: person({ busy }) } });

describe("working hours and busy blocks", () => {
  it("offers every grid start whose meeting fits in the hours", () => {
    expect(clock(input())).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00"]);
    expect(computeSlots(input()).slots[0].endsAt).toEqual(at("10:00"));
  });

  it("lets a meeting touch a busy block but not overlap it", () => {
    expect(clock(withBusy(block("10:00", "11:00")))).toEqual(["09:00", "11:00"]);
  });

  it("joins overlapping and adjacent blocks in any order", () => {
    expect(
      clock(withBusy(block("10:30", "11:00"), block("09:30", "10:00"), block("09:45", "10:30"))),
    ).toEqual(["11:00"]);
  });

  it("joins adjacent working ranges so a meeting may span them", () => {
    const ana = person({ weekly: week([["09:00", "10:00"], ["10:00", "11:00"]]) });
    expect(clock(input({ people: { ana } }))).toEqual(["09:00", "09:30", "10:00"]);
  });

  it("keeps the new meeting's buffers clear on both sides", () => {
    const busy = [block("10:00", "10:30")];
    const people = { ana: person({ busy, weekly: week([["08:00", "13:00"]]) }) };
    expect(clock(input({ people, duration: 30, before: 30, after: 0 }))).toEqual([
      "08:00", "08:30", "09:00", "09:30", "11:00", "11:30", "12:00", "12:30",
    ]);
    expect(clock(input({ people, duration: 30, before: 0, after: 30 }))).toEqual([
      "08:00", "08:30", "09:00", "10:30", "11:00", "11:30", "12:00", "12:30",
    ]);
  });

  it("widens an existing interview by its own stored buffers, added to the new ones", () => {
    const ana = person({
      weekly: week([["08:00", "13:00"]]),
      busy: [{ ...block("10:00", "10:30"), bufferBeforeMins: 30, bufferAfterMins: 60 }],
    });
    expect(clock(input({ people: { ana }, duration: 30 }))).toEqual([
      "08:00", "08:30", "09:00", "11:30", "12:00", "12:30",
    ]);
    expect(clock(input({ people: { ana }, duration: 30, after: 30 }))).toEqual([
      "08:00", "08:30", "11:30", "12:00", "12:30",
    ]);
  });

  it("removes the candidate's own interviews, without buffers", () => {
    expect(
      clock(input({ candidateBusy: [block("10:00", "11:00")], before: 30, after: 30 })),
    ).toEqual(["09:00", "11:00"]);
  });

  it("refuses invalid dates instead of reading them as free", () => {
    expect(() => computeSlots(withBusy({ start: new Date("x"), end: at("10:00") }))).toThrow(
      RangeError,
    );
  });
});

describe("limits", () => {
  const window = { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-12T00:00:00Z") };
  const days = (value: SlotInput) => [
    ...new Set(computeSlots(value).slots.map((slot) => slot.startsAt.toISOString().slice(0, 10))),
  ];

  it("closes a day at the daily limit", () => {
    const counts = countBookings([at("09:00"), at("10:00")], "UTC");
    const ana = person({ ...counts, maxPerDay: 2 });
    expect(days(input({ window, people: { ana } }))[0]).toBe("2027-01-05");
    expect(clock(input({ people: { ana: person({ ...counts, maxPerDay: 3 }) } }))).toHaveLength(5);
  });

  it("closes a Monday-to-Sunday week at the weekly limit", () => {
    const counts = countBookings([at("2027-01-06T09:00:00Z")], "UTC");
    const ana = person({ ...counts, maxPerWeek: 1 });
    expect(days(input({ window, people: { ana } }))).toEqual(["2027-01-11"]);
  });

  it("counts the day on the interviewer's calendar, not UTC", () => {
    // 2027-01-04 23:00 UTC is Tuesday 2027-01-05 in Kolkata.
    const counts = countBookings([at("2027-01-04T23:00:00Z")], "Asia/Kolkata");
    expect([...counts.perDay.keys()]).toEqual(["2027-01-05"]);
    const ana = person({
      timeZone: "Asia/Kolkata",
      weekly: week([["09:00", "10:00"]]),
      maxPerDay: 1,
      ...counts,
    });
    expect(days(input({ window, people: { ana } }))).not.toContain("2027-01-05");
    expect(days(input({ window, people: { ana } }))).toContain("2027-01-04");
  });
});

describe("exceptions and nights", () => {
  const off = (
    startMinute: number | null,
    endMinute: number | null,
    date = "2027-01-04",
  ): AvailabilityException => ({ kind: "off", dateFrom: date, dateTo: date, startMinute, endMinute });
  const extra = (startMinute: number, endMinute: number): AvailabilityException => ({
    ...off(startMinute, endMinute),
    kind: "extra",
  });
  const withExceptions = (...exceptions: AvailabilityException[]) =>
    clock(input({ people: { ana: person({ exceptions }) } }));

  it("removes a whole day or part of it", () => {
    expect(withExceptions(off(null, null))).toEqual([]);
    expect(withExceptions(off(600, 630))).toEqual(["09:00", "10:30", "11:00"]);
  });

  it("adds hours, joined to the weekly ones", () => {
    expect(withExceptions(extra(720, 780))).toEqual([
      "09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00",
    ]);
  });

  it("lets time off win over extra hours", () => {
    expect(withExceptions(extra(720, 840), off(720, 840))).toHaveLength(5);
  });

  it("applies a date range", () => {
    const ana = person({
      exceptions: [{ ...off(null, null, "2027-01-01"), dateTo: "2027-01-05" }],
    });
    const window = { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-07T00:00:00Z") };
    expect(computeSlots(input({ window, people: { ana } })).slots[0].startsAt).toEqual(
      at("2027-01-06T09:00:00Z"),
    );
  });

  it("rejects a malformed exception date", () => {
    expect(() => withExceptions({ ...off(null, null), dateFrom: "2027-1-4" })).toThrow(RangeError);
  });

  it.each([
    ["an overnight range", week([["23:00", "01:00"]], ["monday"])],
    [
      "a range to 24:00 continued the next day",
      {
        ...week([["23:00", "24:00"]], ["monday"]),
        tuesday: [{ start: "00:00", end: "01:00" }],
      },
    ],
  ])("allows a meeting across midnight with %s", (_, weekly) => {
    const window = { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-06T00:00:00Z") };
    expect(clock(input({ window, people: { ana: person({ weekly }) } }))).toEqual([
      "23:00", "23:30", "00:00",
    ]);
  });

  it("keeps hours that started before the window's first day", () => {
    const ana = person({ weekly: week([["23:00", "02:00"]], ["sunday"]) });
    expect(clock(input({ people: { ana } }))).toEqual(["00:00", "00:30", "01:00"]);
  });

  it("applies time off of the next date to overnight hours", () => {
    const ana = person({
      weekly: week([["23:00", "02:00"]], ["monday"]),
      exceptions: [off(null, null, "2027-01-05")],
    });
    const window = { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-06T00:00:00Z") };
    expect(clock(input({ window, people: { ana } }))).toEqual(["23:00"]);
  });
});

describe("window and grid", () => {
  it("includes from and excludes to", () => {
    expect(clock(input({ window: { from: at("09:30"), to: at("10:30") } }))).toEqual([
      "09:30", "10:00",
    ]);
  });

  it("starts on the next grid point when from is between two", () => {
    expect(clock(input({ window: { from: at("09:01"), to: at("10:30") } }))).toEqual([
      "09:30", "10:00",
    ]);
  });

  it.each([
    // Madrid is UTC+1 in January: 09:00 there is 08:00 UTC.
    ["Asia/Kolkata", ["08:30", "09:30"]],
    ["Asia/Kathmandu", ["08:15", "09:15"]],
    ["Europe/Madrid", ["08:00", "09:00", "10:00"]],
  ])("aligns hourly starts to the clock of %s", (gridTimeZone, expected) => {
    const ana = person({ timeZone: "Europe/Madrid" });
    expect(clock(input({ people: { ana }, stepMins: 60, gridTimeZone }))).toEqual(expected);
  });

  it("keeps a panel with a :45 offset bookable", () => {
    const window = { from: at("2027-01-04T00:00:00Z"), to: at("2027-01-05T00:00:00Z") };
    const people = {
      ana: person({ timeZone: "Asia/Kathmandu", weekly: week([["13:00", "18:00"]]) }),
      ben: person({ timeZone: "Europe/Madrid" }),
    };
    const starts = clock(input({ window, people, gridTimeZone: "Europe/Madrid" }));
    expect(starts).toEqual(["08:00", "08:30", "09:00", "09:30", "10:00"]);
  });

  it("bounds the work it accepts", () => {
    const tooLong = { from: at("2027-01-01T00:00:00Z"), to: at("2027-06-01T00:00:00Z") };
    expect(() => computeSlots(input({ window: tooLong }))).toThrow(RangeError);
    expect(() => computeSlots(input({ stepMins: 1 }))).toThrow(RangeError);
    expect(() => computeSlots(input({ duration: 481 }))).toThrow(RangeError);
    const crowd = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`u${i}`, person()]));
    expect(() => computeSlots(input({ people: crowd }))).toThrow(RangeError);
    expect(clock(input({ window: { from: at("10:00"), to: at("09:00") } }))).toEqual([]);
  });
});

describe("groups", () => {
  const hours = (start: string, end: string) => person({ weekly: week([[start, end]]) });
  const eligible = (value: SlotInput) =>
    computeSlots(value).slots.map((slot) => [slot.startsAt.getUTCHours(), slot.eligible]);

  it('needs everyone in an "all of" group', () => {
    const people = { ana: hours("09:00", "11:00"), ben: hours("10:00", "12:00") };
    expect(clock(input({ people }))).toEqual(["10:00"]);
  });

  it('needs one of a "one of" group and lists who can', () => {
    const people = { ana: hours("09:00", "10:00"), ben: hours("10:00", "11:00") };
    expect(eligible(input({ people, stepMins: 60, groups: [one("ana", "ben")] }))).toEqual([
      [9, [["ana"]]],
      [10, [["ben"]]],
    ]);
  });

  it("uses a person once, even across groups", () => {
    const people = { ana: hours("09:00", "11:00"), ben: hours("10:00", "11:00") };
    const groups = [all("ana"), one("ana", "ben")];
    expect(eligible(input({ people, groups, stepMins: 60 }))).toEqual([[10, [["ana"], ["ben"]]]]);
  });

  it("gives two choice groups distinct people and drops picks that would starve the other", () => {
    const people = { ana: hours("09:00", "11:00"), ben: hours("10:00", "11:00") };
    const groups = [one("ana", "ben"), one("ana")];
    // ana must cover the second group, so only ben can take the first.
    expect(eligible(input({ people, groups, stepMins: 60 }))).toEqual([[10, [["ben"], ["ana"]]]]);
    expect(clock(input({ people, groups: [one("ana"), one("ana")] }))).toEqual([]);
  });

  it("ignores observers", () => {
    const groups = [{ ...all("ana"), observerIds: ["eve"] }];
    expect(clock(input({ groups }))).toHaveLength(5);
    expect(explainAvailability(input({ groups })).people.map((p) => p.userId)).toEqual(["ana"]);
  });

  it("never treats a missing person as free", () => {
    expect(clock(input({ groups: [all("ana", "gone")] }))).toEqual([]);
    expect(eligible(input({ groups: [one("gone", "ana")], stepMins: 120 }))).toEqual([
      [10, [["ana"]]],
    ]);
    expect(explainAvailability(input({ groups: [all("ana", "gone")] }))).toMatchObject({
      reason: "people_unavailable",
      people: [{ reason: null }, { userId: "gone", calendar: null, reason: "not_a_member" }],
    });
  });
});

describe("calendar states", () => {
  const busy = [block("09:00", "11:00")];
  const run = (calendar: SlotPerson["calendar"], calendarPolicy: SlotInput["calendarPolicy"]) => {
    const value = input({ people: { ana: person({ calendar }) }, calendarPolicy });
    return [clock(value).length, computeSlots(value).calendars.get("ana")];
  };

  it.each([
    [{ status: "ok", busy }, "hold_back", 1, "calendar"],
    [{ status: "stale", busy }, "hold_back", 1, "stale_calendar"],
    [{ status: "not_connected" }, "hold_back", 5, "harly_only_not_connected"],
    [{ status: "unreadable", wasReadable: false }, "hold_back", 5, "harly_only_unreadable"],
    [{ status: "unreadable", wasReadable: true }, "hold_back", 0, "held_back"],
    [{ status: "unreadable", wasReadable: true }, "use_harly", 5, "harly_only_unreadable"],
  ] as const)("%o under %s", (calendar, policy, count, use) => {
    expect(run(calendar, policy)).toEqual([count, use]);
  });

  it("explains a held back person to the recruiter", () => {
    const ana = person({ calendar: { status: "unreadable", wasReadable: true } });
    expect(explainAvailability(input({ people: { ana } }))).toMatchObject({
      reason: "people_unavailable",
      people: [{ calendar: "held_back", reason: "calendar_unreadable" }],
    });
  });
});

describe("explanations", () => {
  const reasonFor = (overrides: Partial<SlotPerson>) =>
    explainAvailability(input({ people: { ana: person(overrides) } })).people[0].reason;

  it("names what stands in each person's way", () => {
    expect(reasonFor({ weekly: week([]) })).toBe("no_hours");
    expect(reasonFor({ weekly: week([["09:00", "09:30"]]) })).toBe("no_hours");
    expect(reasonFor({ busy: [block("08:00", "13:00")] })).toBe("busy");
    expect(reasonFor({ maxPerDay: 0 })).toBe("day_limit");
    expect(reasonFor({ maxPerWeek: 0 })).toBe("week_limit");
    expect(reasonFor({})).toBeNull();
  });

  it("separates an empty window, a busy candidate and people who never coincide", () => {
    const empty = { from: at("09:00"), to: at("09:00") };
    expect(explainAvailability(input({ window: empty })).reason).toBe("window_empty");
    expect(explainAvailability(input({ candidateBusy: [block("08:00", "13:00")] })).reason).toBe(
      "candidate_busy",
    );
    const people = {
      ana: person({ weekly: week([["09:00", "11:00"]]) }),
      ben: person({ weekly: week([["11:00", "13:00"]]) }),
    };
    expect(explainAvailability(input({ people })).reason).toBe("no_common_time");
    expect(explainAvailability(input()).reason).toBeNull();
  });
});

describe("what a candidate gets and the booking re-check", () => {
  const value = input({ candidateBusy: [block("10:00", "10:30")] });

  it("strips everything but the times", () => {
    expect(Object.keys(candidateSlots(computeSlots(value))[0])).toEqual(["startsAt", "endsAt"]);
  });

  it("confirms exactly the listed starts", () => {
    const listed = computeSlots(value).slots;
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      const start = new Date(at("00:00").getTime() + minute * 60_000);
      expect(checkSlot(value, start)).toEqual(
        listed.find((slot) => slot.startsAt.getTime() === start.getTime()) ?? null,
      );
    }
    expect(checkSlot(value, at("2027-01-04T09:00:00.001Z"))).toBeNull();
  });
});
