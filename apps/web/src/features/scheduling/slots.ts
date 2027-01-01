/**
 * The slot engine: which start times work, and why none do. Pure; the caller
 * loads the data. Listing (`computeSlots`) and the re-check inside a booking
 * transaction (`checkSlot`) share `evaluate`, so they cannot disagree.
 *
 * Everything here is server only: `eligible`, calendar states and reasons must
 * never reach a candidate. Send them `candidateSlots` of the result.
 *
 * Start times are multiples of `stepMins` on the wall clock of `gridTimeZone`,
 * one zone for the whole panel and for every viewer (pass the workspace's). A
 * grid in each interviewer's zone would leave a panel with no common start
 * when offsets differ by :30 or :45; a grid in the candidate's zone would make
 * the offered times depend on who is looking. Someone 5:45 away therefore sees
 * starts at :15 or :45 on their own clock.
 */

import type { WeeklyAvailability } from "@harly/db";

import { localDateKey, zonedParts } from "@/features/reports/window";

import { canStaff } from "./assign";
import {
  MAX_DURATION_MINS,
  MAX_GROUPS,
  MAX_PEOPLE,
  SLOT_STEP_MINS,
  type BookingGroup,
  type CalendarOutagePolicy,
} from "./rules";
import { boundaryInstant, shiftDateKey, weekdayOfDateKey, weekKey } from "./time";

export type Interval = { start: Date; end: Date };

/** A Harly interview or hold. Its own stored buffers widen it. */
export type BusyInterval = Interval & {
  bufferBeforeMins?: number | null;
  bufferAfterMins?: number | null;
};

/** What the calendar port knows about one person. There is no default. */
export type CalendarState =
  | { status: "ok" | "stale"; busy: readonly Interval[] }
  /**
   * `wasReadable`: it answered before, so its blocks are now unknown. `busy`:
   * what other calendars of the same person do say.
   */
  | { status: "unreadable"; wasReadable: boolean; busy?: readonly Interval[] }
  | { status: "not_connected" };

export type CalendarUse =
  | "calendar"
  | "stale_calendar"
  | "harly_only_not_connected"
  | "harly_only_unreadable"
  | "held_back";

/** Dates are local to the person. Minutes may pass 1440; null means all day. */
export type AvailabilityException = {
  dateFrom: string;
  dateTo: string;
  kind: "off" | "extra";
  startMinute: number | null;
  endMinute: number | null;
};

export type SlotPerson = {
  timeZone: string;
  /** `end` at or before `start` crosses midnight; "24:00" ends the day. */
  weekly: WeeklyAvailability;
  exceptions: readonly AvailabilityException[];
  /** Harly interviews (any source) and holds. Not the external calendar. */
  busy: readonly BusyInterval[];
  calendar: CalendarState;
  /** `countBookings` of their interviews, in their zone. */
  perDay: ReadonlyMap<string, number>;
  perWeek: ReadonlyMap<string, number>;
  maxPerDay: number;
  maxPerWeek: number | null;
};

export type Segment = {
  durationMins: number;
  bufferBeforeMins: number;
  bufferAfterMins: number;
  groups: readonly BookingGroup[];
};

export type SlotInput = {
  /** Starts allowed: `from` inclusive, `to` exclusive. See `bookingWindow`. */
  window: { from: Date; to: Date };
  segments: readonly [Segment];
  stepMins: number;
  gridTimeZone: string;
  calendarPolicy: CalendarOutagePolicy;
  /** A group member missing here (left, archived) is never free. */
  people: ReadonlyMap<string, SlotPerson>;
  candidateBusy: readonly Interval[];
};

export type Slot = {
  startsAt: Date;
  endsAt: Date;
  /** Per group: everyone for "all", whoever can complete the panel for "one". */
  eligible: string[][];
};

export type SlotResult = {
  slots: Slot[];
  /** How each person's external calendar was treated. */
  calendars: Map<string, CalendarUse>;
};

type Blocker = "outsideHours" | "busy" | "dayLimit" | "weekLimit";

export type PersonExplanation = {
  userId: string;
  calendar: CalendarUse | null;
  /** Start times this person alone could take. */
  open: number;
  blocked: Record<Blocker, number>;
  reason: "not_a_member" | "calendar_unreadable" | "no_hours" | "busy" | "day_limit" | "week_limit" | null;
};

export type AvailabilityExplanation = {
  /** Null when there are slots. */
  reason: "window_empty" | "people_unavailable" | "candidate_busy" | "no_common_time" | null;
  people: PersonExplanation[];
};

const MINUTE_MS = 60_000;
const MAX_WINDOW_DAYS = 62;

type Range = readonly [start: number, end: number];

type PreparedPerson = {
  source: SlotPerson;
  calendar: CalendarUse;
  work: Range[];
  busy: Range[];
  dayKey: (instant: number) => string;
};

function time(date: Date): number {
  const value = date.getTime();
  // An invalid date compares false with everything and would read as free.
  if (Number.isNaN(value)) throw new RangeError("Invalid date in scheduling input.");
  return value;
}

/** Sorted and disjoint; touching ranges join, empty ones drop. */
function merge(ranges: Range[]): Range[] {
  const merged: [number, number][] = [];
  for (const [start, end] of ranges.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function subtract(from: Range[], cuts: Range[]): Range[] {
  const left: Range[] = [];
  for (const [start, end] of from) {
    let cursor = start;
    for (const [cutStart, cutEnd] of cuts) {
      if (cutEnd <= cursor || cutStart >= end) continue;
      if (cutStart > cursor) left.push([cursor, cutStart]);
      cursor = cutEnd;
    }
    if (end > cursor) left.push([cursor, end]);
  }
  return left;
}

/** The first range ending after `instant`, in a merged list. */
function firstEndingAfter(ranges: Range[], instant: number): Range | undefined {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle][1] > instant) high = middle;
    else low = middle + 1;
  }
  return ranges[low];
}

function overlaps(ranges: Range[], start: number, end: number): boolean {
  const range = firstEndingAfter(ranges, start);
  return range !== undefined && range[0] < end;
}

function contains(ranges: Range[], start: number, end: number): boolean {
  const range = firstEndingAfter(ranges, end - 1);
  return range !== undefined && range[0] <= start && range[1] >= end;
}

function clockMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  if (!(minutes <= 24 * 60) || Number(match![2]) > 59) {
    throw new RangeError(`Invalid time of day: ${value}`);
  }
  return minutes;
}

const WEEKDAY_KEYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const satisfies readonly (keyof WeeklyAvailability)[];

/** Remembers a lookup: zone conversions are the expensive part of a listing. */
function memo<K, V>(compute: (key: K) => V): (key: K) => V {
  const seen = new Map<K, V>();
  return (key) => {
    let value = seen.get(key);
    if (value === undefined) {
      value = compute(key);
      seen.set(key, value);
    }
    return value;
  };
}

type ZoneClock = {
  /** `boundaryInstant` of a date and minute. */
  at: (date: string, minutes: number) => number;
  dayKey: (instant: number) => string;
};

function zoneClock(zone: string): ZoneClock {
  const edge = memo((key: string) => {
    const [date, minutes] = key.split(" ");
    return boundaryInstant(date, Number(minutes), zone).getTime();
  });
  return {
    at: (date, minutes) => edge(`${date} ${minutes}`),
    dayKey: memo((instant: number) => localDateKey(new Date(instant), zone)),
  };
}

/** Weekly hours plus extra hours minus time off, as instants. */
function workingRanges(
  person: SlotPerson,
  { at, dayKey }: ZoneClock,
  from: number,
  to: number,
): Range[] {
  // Two days before: overnight hours of an earlier date can reach the window.
  const first = shiftDateKey(dayKey(from), -2);
  const last = shiftDateKey(dayKey(to), 1);

  const hours: Range[] = [];
  for (let date = first; date <= last; date = shiftDateKey(date, 1)) {
    for (const range of person.weekly[WEEKDAY_KEYS[weekdayOfDateKey(date)]]) {
      const start = clockMinutes(range.start);
      let end = clockMinutes(range.end);
      if (end === start) continue;
      if (end < start) end += 24 * 60;
      hours.push([at(date, start), at(date, end)]);
    }
  }

  const off: Range[] = [];
  for (const exception of person.exceptions) {
    const { startMinute, endMinute, kind } = exception;
    // Dates compare as text below, so a malformed one must not slip through.
    weekdayOfDateKey(exception.dateFrom);
    weekdayOfDateKey(exception.dateTo);
    for (const minute of [startMinute, endMinute]) {
      if (minute !== null && !(Number.isInteger(minute) && minute >= 0 && minute <= 2880)) {
        throw new RangeError(`Invalid exception minute: ${minute}`);
      }
    }
    // Extra hours without a range add nothing; time off without one is all day.
    if (kind === "extra" && (startMinute === null || endMinute === null)) continue;
    const target = kind === "off" ? off : hours;
    const begin = exception.dateFrom > first ? exception.dateFrom : first;
    const finish = exception.dateTo < last ? exception.dateTo : last;
    for (let date = begin; date <= finish; date = shiftDateKey(date, 1)) {
      target.push([at(date, startMinute ?? 0), at(date, endMinute ?? 24 * 60)]);
    }
  }

  return subtract(merge(hours), merge(off));
}

function calendarUse(state: CalendarState, policy: CalendarOutagePolicy): CalendarUse {
  switch (state.status) {
    case "ok":
      return "calendar";
    case "stale":
      return "stale_calendar";
    case "not_connected":
      return "harly_only_not_connected";
    case "unreadable":
      return state.wasReadable && policy === "hold_back" ? "held_back" : "harly_only_unreadable";
  }
}

type Prepared = {
  segment: Segment;
  from: number;
  to: number;
  gridMinutes: (instant: number) => number;
  memberIds: string[];
  people: Map<string, PreparedPerson>;
  candidate: Range[];
};

function prepare(input: SlotInput): Prepared {
  const [segment] = input.segments;
  const from = time(input.window.from);
  const to = time(input.window.to);
  const memberIds = [...new Set(segment.groups.flatMap((group) => group.userIds))];
  if (
    !SLOT_STEP_MINS.some((step) => step === input.stepMins) ||
    !(segment.durationMins > 0 && segment.durationMins <= MAX_DURATION_MINS) ||
    !(segment.bufferBeforeMins >= 0 && segment.bufferAfterMins >= 0) ||
    segment.groups.length === 0 ||
    segment.groups.length > MAX_GROUPS ||
    memberIds.length > MAX_PEOPLE ||
    to - from > MAX_WINDOW_DAYS * 24 * 60 * MINUTE_MS
  ) {
    throw new RangeError("Scheduling input is out of bounds.");
  }

  // People in one zone share the lookups.
  const clockOf = memo(zoneClock);
  const people = new Map<string, PreparedPerson>();
  for (const userId of memberIds) {
    const source = input.people.get(userId);
    if (!source) continue;
    const calendar = calendarUse(source.calendar, input.calendarPolicy);
    const busy = source.busy.map(
      (block): Range => [
        time(block.start) - (block.bufferBeforeMins ?? 0) * MINUTE_MS,
        time(block.end) + (block.bufferAfterMins ?? 0) * MINUTE_MS,
      ],
    );
    if (source.calendar.status !== "not_connected") {
      for (const block of source.calendar.busy ?? []) busy.push([time(block.start), time(block.end)]);
    }
    const clock = clockOf(source.timeZone);
    const lastEnd = to + segment.durationMins * MINUTE_MS;
    people.set(userId, {
      source,
      calendar,
      work: from < to ? workingRanges(source, clock, from, lastEnd) : [],
      busy: merge(busy),
      dayKey: clock.dayKey,
    });
  }

  return {
    segment,
    from,
    to,
    gridMinutes: (instant) => {
      const parts = zonedParts(new Date(instant), input.gridTimeZone);
      return parts.hour * 60 + parts.minute;
    },
    memberIds,
    people,
    candidate: merge(input.candidateBusy.map((block): Range => [time(block.start), time(block.end)])),
  };
}

function isStart(prepared: Prepared, stepMins: number, instant: number): boolean {
  return (
    instant >= prepared.from &&
    instant < prepared.to &&
    instant % MINUTE_MS === 0 &&
    prepared.gridMinutes(instant) % stepMins === 0
  );
}

function gridStarts(prepared: Prepared, stepMins: number): number[] {
  // Zone offsets are multiples of a quarter hour.
  const tick = (stepMins % 15 === 0 ? 15 : 5) * MINUTE_MS;
  const starts: number[] = [];
  for (let at = Math.ceil(prepared.from / tick) * tick; at < prepared.to; at += tick) {
    if (isStart(prepared, stepMins, at)) starts.push(at);
  }
  return starts;
}

/** Why this person cannot take a meeting starting then, or null. */
function blocker(segment: Segment, person: PreparedPerson, start: number): Blocker | null {
  const end = start + segment.durationMins * MINUTE_MS;
  if (!contains(person.work, start, end)) return "outsideHours";
  const bufferedStart = start - segment.bufferBeforeMins * MINUTE_MS;
  const bufferedEnd = end + segment.bufferAfterMins * MINUTE_MS;
  if (overlaps(person.busy, bufferedStart, bufferedEnd)) return "busy";
  const { source } = person;
  const day = person.dayKey(start);
  if ((source.perDay.get(day) ?? 0) >= source.maxPerDay) return "dayLimit";
  if (source.maxPerWeek !== null && (source.perWeek.get(weekKey(day)) ?? 0) >= source.maxPerWeek) {
    return "weekLimit";
  }
  return null;
}

/** The one definition of a bookable slot. */
function evaluate(prepared: Prepared, start: number): Slot | null {
  const { segment } = prepared;
  const end = start + segment.durationMins * MINUTE_MS;
  if (overlaps(prepared.candidate, start, end)) return null;

  const free = new Set(
    prepared.memberIds.filter((id) => {
      const person = prepared.people.get(id);
      return (
        person !== undefined &&
        person.calendar !== "held_back" &&
        blocker(segment, person, start) === null
      );
    }),
  );
  const taken = new Set<string>();
  for (const group of segment.groups) {
    if (group.mode !== "all") continue;
    for (const id of group.userIds) {
      if (!free.has(id)) return null;
      taken.add(id);
    }
  }
  const choices = segment.groups.flatMap((group) =>
    group.mode === "one" ? [group.userIds.filter((id) => free.has(id) && !taken.has(id))] : [],
  );
  if (!canStaff(choices, taken)) return null;

  let next = 0;
  const eligible = segment.groups.map((group) => {
    if (group.mode === "all") return [...group.userIds];
    const index = next++;
    const others = choices.filter((_, other) => other !== index);
    return choices[index].filter((id) => canStaff(others, new Set([...taken, id])));
  });
  return { startsAt: new Date(start), endsAt: new Date(end), eligible };
}

function collect(prepared: Prepared, starts: number[]): Slot[] {
  return starts.flatMap((start) => evaluate(prepared, start) ?? []);
}

function calendarsOf(prepared: Prepared): Map<string, CalendarUse> {
  return new Map([...prepared.people].map(([id, person]) => [id, person.calendar]));
}

export function computeSlots(input: SlotInput): SlotResult {
  const prepared = prepare(input);
  return {
    slots: collect(prepared, gridStarts(prepared, input.stepMins)),
    calendars: calendarsOf(prepared),
  };
}

/**
 * The same answer `computeSlots` gives for one start time, or null. Call it
 * inside the booking transaction with data reloaded after the locks and the
 * whole policy window.
 */
export function checkSlot(input: SlotInput, startsAt: Date): Slot | null {
  const prepared = prepare(input);
  const start = time(startsAt);
  return isStart(prepared, input.stepMins, start) ? evaluate(prepared, start) : null;
}

/** All a candidate may learn about the slots. */
export function candidateSlots(result: SlotResult): { startsAt: Date; endsAt: Date }[] {
  return result.slots.map(({ startsAt, endsAt }) => ({ startsAt, endsAt }));
}

const REASON_OF = {
  outsideHours: "no_hours",
  busy: "busy",
  dayLimit: "day_limit",
  weekLimit: "week_limit",
} as const;

/** For the recruiter only: what stands in the way, person by person. */
export function explainAvailability(input: SlotInput): AvailabilityExplanation {
  const prepared = prepare(input);
  const { segment } = prepared;
  const starts = gridStarts(prepared, input.stepMins);

  const people = prepared.memberIds.map((userId): PersonExplanation => {
    const person = prepared.people.get(userId);
    const blocked = { outsideHours: 0, busy: 0, dayLimit: 0, weekLimit: 0 };
    let open = 0;
    if (!person || person.calendar === "held_back") {
      return {
        userId,
        calendar: person?.calendar ?? null,
        open,
        blocked,
        reason: person ? "calendar_unreadable" : "not_a_member",
      };
    }
    for (const start of starts) {
      const why = blocker(segment, person, start);
      if (why) blocked[why] += 1;
      else open += 1;
    }
    // Hours that exist but are used up say more than the nights outside them.
    const [most] = (["busy", "dayLimit", "weekLimit"] as const)
      .filter((key) => blocked[key] > 0)
      .sort((a, b) => blocked[b] - blocked[a]);
    return {
      userId,
      calendar: person.calendar,
      open,
      blocked,
      reason: open > 0 || starts.length === 0 ? null : REASON_OF[most ?? "outsideHours"],
    };
  });

  const usable = new Set(people.filter((person) => person.open > 0).map((person) => person.userId));
  const someGroupEmpty = segment.groups.some((group) =>
    group.mode === "all"
      ? group.userIds.some((id) => !usable.has(id))
      : !group.userIds.some((id) => usable.has(id)),
  );
  let reason: AvailabilityExplanation["reason"] = null;
  if (starts.length === 0) reason = "window_empty";
  else if (collect(prepared, starts).length === 0) {
    if (someGroupEmpty) reason = "people_unavailable";
    else if (collect({ ...prepared, candidate: [] }, starts).length > 0) reason = "candidate_busy";
    else reason = "no_common_time";
  }
  return { reason, people };
}
