/**
 * Calendar helpers for offer dates. Client-safe (no server imports).
 *
 * An offer carries two dates with different meanings:
 *  - `startDate` is a plain calendar day (the first day of work). It is stored
 *    as noon UTC so every timezone shows the same day.
 *  - `expiresAt` is the respond-by deadline. It is an instant: the end of the
 *    chosen day in the workspace timezone, so the candidate has the whole day.
 */

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Offset (ms) of `timeZone` from UTC at `instant`: local wall time minus UTC. */
function timeZoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
    value("second"),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** A usable IANA zone, falling back to UTC for empty or unknown values. */
export function resolveOfferTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** `yyyy-mm-dd` of `instant` as seen in `timeZone`. */
export function calendarDayInTimeZone(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: resolveOfferTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** The last millisecond of `day` (`yyyy-mm-dd`) in `timeZone`, or null when malformed. */
export function endOfDayInTimeZone(day: string, timeZone: string): Date | null {
  if (!DAY_PATTERN.test(day)) return null;
  const zone = resolveOfferTimeZone(timeZone);
  const [year, month, date] = day.split("-").map(Number);
  const wallClock = Date.UTC(year, month - 1, date, 23, 59, 59, 999);
  if (Number.isNaN(wallClock)) return null;
  // The offset can differ between the guess and the real instant around a DST
  // change, so settle it with a second pass.
  let instant = wallClock - timeZoneOffsetMs(wallClock, zone);
  instant = wallClock - timeZoneOffsetMs(instant, zone);
  return new Date(instant);
}

/** Start date input (`yyyy-mm-dd`) -> the noon-UTC instant stored on the offer. */
export function startOfWorkDay(day: string): Date | null {
  if (!DAY_PATTERN.test(day)) return null;
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `yyyy-mm-dd` of a stored start date (a calendar day, read in UTC). */
export function startDayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}
