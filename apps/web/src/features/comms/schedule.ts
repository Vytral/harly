/**
 * When team mail may leave, in the member's own time zone. Pure, so the
 * preferences screen can say "next digest: Monday 08:00" with the same rules.
 */
import { addCalendarDays, zonedParts } from "@/features/reports/window";
import { instantAtWallClock } from "@/server/reports/cadence";

export type DeliverySchedule = {
  timeZone: string;
  /** Minute of the local day the digest is due. */
  digestMinute: number;
  /** Weekdays a digest may leave on, 0 is Sunday; `null` is every day. */
  digestDays: number[] | null;
  /** Local minutes; both or neither. The window may cross midnight. */
  quietStart: number | null;
  quietEnd: number | null;
};

type CalendarDate = { year: number; month: number; day: number };

/** A wall-clock time the clocks skip over moves forward; a repeated one is the later. */
function at(date: CalendarDate, minute: number, timeZone: string): Date {
  return instantAtWallClock(
    { ...date, hour: Math.floor(minute / 60), minute: minute % 60, second: 0 },
    timeZone,
  );
}

/** The end of the quiet hours `instant` falls in, or null when it is outside them. */
export function quietEndsAt(instant: Date, schedule: DeliverySchedule): Date | null {
  const { quietStart: start, quietEnd: end, timeZone } = schedule;
  if (start === null || end === null || start === end) return null;
  const wall = zonedParts(instant, timeZone);
  const minute = wall.hour * 60 + wall.minute;
  const quiet = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (!quiet) return null;
  const today = { year: wall.year, month: wall.month, day: wall.day };
  return at(minute < end ? today : addCalendarDays(today, 1), end, timeZone);
}

/** `instant`, or the end of the quiet hours it falls in. */
export function deliverableAt(instant: Date, schedule: DeliverySchedule): Date {
  return quietEndsAt(instant, schedule) ?? instant;
}

/** The next digest strictly after `now`. */
export function nextDigestAt(now: Date, schedule: DeliverySchedule): Date {
  const wall = zonedParts(now, schedule.timeZone);
  let date = { year: wall.year, month: wall.month, day: wall.day };
  // Eight days reach any weekday, today's included when its time has passed.
  for (let i = 0; i <= 7; i += 1, date = addCalendarDays(date, 1)) {
    const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    if (schedule.digestDays && !schedule.digestDays.includes(weekday)) continue;
    const slot = at(date, schedule.digestMinute, schedule.timeZone);
    if (slot > now) return deliverableAt(slot, schedule);
  }
  return deliverableAt(at(date, schedule.digestMinute, schedule.timeZone), schedule);
}
