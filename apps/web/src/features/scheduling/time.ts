/**
 * Calendar math for scheduling, on top of the conversions the app already has.
 * Plain and client-safe.
 */

import { NonexistentLocalTimeError, parseScheduledAt } from "@/features/interviews/shared";
import { addCalendarDays, localDateKey } from "@/features/reports/window";

const MINUTE_MS = 60_000;
const DAY_MINS = 24 * 60;

function parseDateKey(key: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) throw new RangeError(`Invalid date: ${key}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function shiftDateKey(key: string, days: number): string {
  const date = addCalendarDays(parseDateKey(key), days);
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).toISOString().slice(0, 10);
}

export function weekdayOfDateKey(key: string): number {
  const { year, month, day } = parseDateKey(key);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** A week is named after its Monday. */
export function weekKey(dateKey: string): string {
  return shiftDateKey(dateKey, -((weekdayOfDateKey(dateKey) + 6) % 7));
}

/**
 * The instant at which a zone's clock reads `minutes` after 00:00 on `dateKey`;
 * 1440 or more reaches into later dates. A repeated time means its first
 * occurrence. A skipped time means the first one that exists after it, which
 * is only right for the edge of a range, never for a time shown to a person.
 */
export function boundaryInstant(dateKey: string, minutes: number, timeZone: string): Date {
  let wall = minutes;
  for (;;) {
    const date = shiftDateKey(dateKey, Math.floor(wall / DAY_MINS));
    const inDay = wall % DAY_MINS;
    const hh = String(Math.floor(inDay / 60)).padStart(2, "0");
    const mm = String(inDay % 60).padStart(2, "0");
    try {
      return parseScheduledAt(`${date}T${hh}:${mm}`, timeZone);
    } catch (error) {
      if (!(error instanceof NonexistentLocalTimeError)) throw error;
      // Clocks only jump to a multiple of a quarter hour.
      wall = (Math.floor(wall / 15) + 1) * 15;
    }
  }
}

/**
 * Interviews per local day and per local week, in the shape the slot engine
 * takes for one interviewer. `timeZone` must be that interviewer's.
 */
export function countBookings(starts: readonly Date[], timeZone: string) {
  const perDay = new Map<string, number>();
  const perWeek = new Map<string, number>();
  for (const start of starts) {
    const day = localDateKey(start, timeZone);
    const week = weekKey(day);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
  }
  return { perDay, perWeek };
}

/**
 * What to load (busy blocks and interviews to count) so that every start in
 * `window` sees its whole local week and its buffers. Listing and booking must
 * both use it, or they can disagree.
 */
export function loadRange(window: { from: Date; to: Date }): { from: Date; to: Date } {
  const margin = 8 * DAY_MINS * MINUTE_MS;
  return {
    from: new Date(window.from.getTime() - margin),
    to: new Date(window.to.getTime() + margin),
  };
}
