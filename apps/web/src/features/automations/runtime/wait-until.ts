/**
 * "Wait until a date": the deadline of a `delay` step with mode `until`. Pure,
 * shared by the worker, validation and the simulator.
 */
import { zonedDateTime } from "./local-time";

const DAY_MS = 86_400_000;
export const WAIT_UNTIL_HORIZON_MS = 180 * DAY_MS;

export const WAIT_DATE_INVALID = "WAIT_DATE_INVALID";
export const WAIT_TOO_FAR = "WAIT_DATE_TOO_FAR";

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The instant an ISO value names. A value with an offset is exact. A date alone,
 * or a time without offset, is read in `timeZone` (UTC when unset).
 */
export function instantOf(value: unknown, timeZone = "UTC"): Date | null {
  if (typeof value !== "string") return null;
  const match = DATE.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour = "00", minute = "00", second = "00", offset] = match;
  const wall = {
    year: Number(year), month: Number(month), day: Number(day),
    hour: Number(hour), minute: Number(minute), second: Number(second),
  };
  // Rejects dates the calendar does not have, such as 30 February.
  const calendar = new Date(Date.UTC(wall.year, wall.month - 1, wall.day));
  if (calendar.getUTCDate() !== wall.day || calendar.getUTCMonth() !== wall.month - 1) return null;
  if (wall.hour > 23 || wall.minute > 59 || wall.second > 59) return null;
  if (offset) {
    const exact = new Date(value.trim());
    return Number.isNaN(exact.getTime()) ? null : exact;
  }
  try {
    return zonedDateTime(wall, timeZone);
  } catch {
    return null;
  }
}

/** The moment to resume, or why the step cannot wait. A past moment is allowed. */
export function waitUntilDeadline(
  value: unknown,
  offsetMs: number | undefined,
  timeZone: string | undefined,
  now = new Date(),
): { ok: true; at: Date } | { ok: false; code: string } {
  const date = instantOf(value, timeZone);
  if (!date) return { ok: false, code: WAIT_DATE_INVALID };
  const at = new Date(date.getTime() + (offsetMs ?? 0));
  return at.getTime() - now.getTime() > WAIT_UNTIL_HORIZON_MS
    ? { ok: false, code: WAIT_TOO_FAR }
    : { ok: true, at };
}
