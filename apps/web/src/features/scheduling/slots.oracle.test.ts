/**
 * The engine against a naive re-implementation that walks five minute cells,
 * over seeded random cases around clock changes. A failure prints its seed.
 */

import type { WeeklyAvailability } from "@harly/db";
import { describe, expect, it } from "vitest";

import type { BookingGroup } from "./rules";
import { checkSlot, computeSlots, type SlotInput, type SlotPerson } from "./slots";
import { countBookings } from "./time";

const CELL = 5 * 60_000;
const DAY = 24 * 60 * 60_000;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

const ZONES = [
  "UTC",
  "Europe/Madrid",
  "America/New_York",
  "America/Santiago",
  "Australia/Lord_Howe",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "Pacific/Apia",
];
const EPOCHS = [
  "2027-03-27",
  "2027-04-03",
  "2026-09-05",
  "2026-10-24",
  "2026-10-31",
  "2027-03-13",
  "2011-12-29",
  "2020-09-26",
];

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]) => items[int(0, items.length - 1)],
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** "YYYY-MM-DDTHH:mm" as the zone's clock shows the instant. */
function wall(instant: number, zone: string): string {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, format);
  }
  return format.format(instant).replace(" ", "T");
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00Z`) + days * DAY).toISOString().slice(0, 10);

const edges = new Map<string, number>();

/** First instant at which the zone's clock has reached `minutes` of `date`. */
function edge(date: string, minutes: number, zone: string): number {
  const target = new Date(Date.parse(`${date}T00:00Z`) + minutes * 60_000).toISOString().slice(0, 16);
  const key = `${zone} ${target}`;
  let instant = edges.get(key);
  if (instant === undefined) {
    instant = Date.parse(`${target}Z`) - 15 * 60 * 60_000;
    while (wall(instant, zone) < target) instant += CELL;
    edges.set(key, instant);
  }
  return instant;
}

function cells(into: Set<number>, start: number, end: number) {
  for (let at = start; at < end; at += CELL) into.add(at);
}

function every(start: number, end: number, test: (cell: number) => boolean): boolean {
  for (let at = start; at < end; at += CELL) if (!test(at)) return false;
  return true;
}

function weekOf(date: string): string {
  let day = date;
  while (new Date(`${day}T00:00Z`).getUTCDay() !== 1) day = addDays(day, -1);
  return day;
}

type Case = { input: SlotInput; starts: Map<string, Date[]> };

function naive(c: Case): { start: number; eligible: string[][] }[] {
  const { input } = c;
  const [segment] = input.segments;
  const from = input.window.from.getTime();
  const to = input.window.to.getTime();
  const first = addDays(wall(from, "UTC").slice(0, 10), -4);

  const sets = new Map(
    [...input.people].map(([id, person]) => {
      const work = new Set<number>();
      const off = new Set<number>();
      const busy = new Set<number>();
      for (let i = 0; i < 12; i++) {
        const date = addDays(first, i);
        const zone = person.timeZone;
        for (const range of person.weekly[DAYS[new Date(`${date}T00:00Z`).getUTCDay()]]) {
          const [start, end] = [range.start, range.end].map(
            (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)),
          );
          if (start === end) continue;
          cells(work, edge(date, start, zone), edge(date, end < start ? end + 1440 : end, zone));
        }
        for (const x of person.exceptions) {
          if (date < x.dateFrom || date > x.dateTo) continue;
          cells(
            x.kind === "off" ? off : work,
            edge(date, x.startMinute ?? 0, zone),
            edge(date, x.endMinute ?? 1440, zone),
          );
        }
      }
      for (const b of person.busy) {
        cells(
          busy,
          b.start.getTime() - (b.bufferBeforeMins ?? 0) * 60_000,
          b.end.getTime() + (b.bufferAfterMins ?? 0) * 60_000,
        );
      }
      if (person.calendar.status === "ok") {
        for (const b of person.calendar.busy) cells(busy, b.start.getTime(), b.end.getTime());
      }
      return [id, { person, work, off, busy }] as const;
    }),
  );

  const free = (id: string, start: number) => {
    const entry = sets.get(id);
    if (!entry) return false;
    const { person, work, off, busy } = entry;
    if (person.calendar.status === "unreadable" && person.calendar.wasReadable) return false;
    const end = start + segment.durationMins * 60_000;
    const day = wall(start, person.timeZone).slice(0, 10);
    const counted = c.starts.get(id)!.map((s) => wall(s.getTime(), person.timeZone).slice(0, 10));
    return (
      every(start, end, (cell) => work.has(cell) && !off.has(cell)) &&
      every(
        start - segment.bufferBeforeMins * 60_000,
        end + segment.bufferAfterMins * 60_000,
        (cell) => !busy.has(cell),
      ) &&
      counted.filter((d) => d === day).length < person.maxPerDay &&
      (person.maxPerWeek === null ||
        counted.filter((d) => weekOf(d) === weekOf(day)).length < person.maxPerWeek)
    );
  };

  const result: { start: number; eligible: string[][] }[] = [];
  for (let start = Math.ceil(from / CELL) * CELL; start < to; start += CELL) {
    const local = wall(start, input.gridTimeZone);
    const minute = Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
    if (minute % input.stepMins !== 0) continue;
    const end = start + segment.durationMins * 60_000;
    if (input.candidateBusy.some((b) => b.start.getTime() < end && b.end.getTime() > start)) continue;

    // Every way of staffing the groups.
    const panels: string[][][] = [];
    const build = (index: number, used: Set<string>, panel: string[][]) => {
      if (index === segment.groups.length) return void panels.push(panel);
      const group = segment.groups[index];
      if (group.mode === "all") return build(index + 1, used, [...panel, group.userIds]);
      for (const id of group.userIds) {
        if (!used.has(id) && free(id, start)) {
          build(index + 1, new Set([...used, id]), [...panel, [id]]);
        }
      }
    };
    const fixed = segment.groups.flatMap((g) => (g.mode === "all" ? g.userIds : []));
    if (!fixed.every((id) => free(id, start))) continue;
    build(0, new Set(fixed), []);
    if (panels.length === 0) continue;
    result.push({
      start,
      eligible: segment.groups.map((group, i) =>
        group.userIds.filter((id) => panels.some((panel) => panel[i].includes(id))),
      ),
    });
  }
  return result;
}

function generate(seed: number): Case {
  const r = random(seed);
  const epoch = r.pick(EPOCHS);
  const origin = Date.parse(`${epoch}T00:00Z`);
  const from = origin - DAY + r.int(0, 288) * CELL;
  const to = from + r.int(1, 3) * DAY;
  const block = () => {
    const start = origin + r.int(-288, 4 * 288) * CELL;
    return { start: new Date(start), end: new Date(start + r.int(1, 60) * CELL) };
  };
  const times = () => Array.from({ length: r.int(0, 5) }, block);
  const clock = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

  const ids = ["a", "b", "c", "d"].slice(0, r.int(1, 4));
  const starts = new Map<string, Date[]>();
  const people = new Map<string, SlotPerson>();
  for (const id of ids) {
    const timeZone = r.pick(ZONES);
    const weekly = Object.fromEntries(
      DAYS.map((day) => {
        if (r.chance(0.2)) return [day, []];
        const start = r.int(0, 92) * 15;
        const end = Math.min(1440, start + r.int(4, 56) * 15);
        const overnight = r.chance(0.15);
        return [day, [{ start: clock(start), end: clock(overnight ? r.int(0, 12) * 15 : end) }]];
      }),
    ) as WeeklyAvailability;
    const exceptions = Array.from({ length: r.int(0, 3) }, () => {
      const dateFrom = addDays(epoch, r.int(-1, 3));
      const startMinute = r.chance(0.3) ? null : r.int(0, 80) * 15;
      return {
        kind: r.chance(0.5) ? ("off" as const) : ("extra" as const),
        dateFrom,
        dateTo: addDays(dateFrom, r.int(0, 1)),
        startMinute: startMinute,
        endMinute: startMinute === null ? null : startMinute + r.int(2, 30) * 15,
      };
    // Extra hours without a range add nothing, which the oracle does not model.
    }).filter((x) => x.kind === "off" || x.startMinute !== null);
    const booked = times();
    starts.set(id, booked.map((b) => b.start));
    people.set(id, {
      timeZone,
      weekly,
      exceptions,
      busy: booked.map((b) => ({
        ...b,
        bufferBeforeMins: r.int(0, 3) * 5,
        bufferAfterMins: r.int(0, 3) * 5,
      })),
      calendar: r.pick([
        { status: "ok" as const, busy: times() },
        { status: "not_connected" as const },
        { status: "unreadable" as const, wasReadable: r.chance(0.3) },
      ]),
      ...countBookings(booked.map((b) => b.start), timeZone),
      maxPerDay: r.int(1, 4),
      maxPerWeek: r.chance(0.5) ? null : r.int(1, 6),
    });
  }

  const some = () => {
    const chosen = ids.filter(() => r.chance(0.5));
    return chosen.length ? chosen : [r.pick(ids)];
  };
  const groups: BookingGroup[] = Array.from({ length: r.int(1, 3) }, () => ({
    mode: r.chance(0.3) ? "all" : "one",
    userIds: some(),
    observerIds: [],
  }));

  return {
    starts,
    input: {
      window: { from: new Date(from), to: new Date(to) },
      segments: [
        {
          durationMins: r.int(1, 18) * 5,
          bufferBeforeMins: r.int(0, 4) * 5,
          bufferAfterMins: r.int(0, 4) * 5,
          groups,
        },
      ],
      stepMins: r.pick([5, 15, 30, 45, 60]),
      gridTimeZone: r.pick(ZONES),
      calendarPolicy: "hold_back",
      candidateBusy: times(),
      people,
    },
  };
}

describe("computeSlots against a naive oracle", () => {
  it("agrees on 400 seeded cases", { timeout: 60_000 }, () => {
    let total = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const c = generate(seed);
      const actual = computeSlots(c.input).slots;
      total += actual.length;
      expect(
        actual.map((slot) => ({ start: slot.startsAt.getTime(), eligible: slot.eligible })),
        `seed ${seed}`,
      ).toEqual(naive(c));
      const sample = actual[seed % Math.max(actual.length, 1)];
      if (sample) expect(checkSlot(c.input, sample.startsAt), `seed ${seed}`).toEqual(sample);
    }
    // Guards against a generator that only produces empty cases.
    expect(total).toBeGreaterThan(2000);
  });
});
