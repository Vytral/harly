import {
  addCalendarDays,
  localDateKey,
  normalizeTimeZone,
  zonedMidnight,
} from "@/features/reports/window";

/**
 * "Apply until" handling. A recruiter picks a calendar day, and the job should
 * stay open through the end of that day in the workspace time zone, not stop at
 * midnight UTC (which closed it a day early for everyone west of Greenwich).
 *
 * The form schema parses the day as a UTC-midnight `Date`. Any `Date` that is
 * exactly UTC midnight is therefore read as a date-only value; any other
 * instant (an already normalised value read back from the database) is kept.
 */

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

function isUtcMidnight(value: Date): boolean {
  return (
    value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0
  );
}

/** Last millisecond of a calendar day in a zone. */
export function endOfLocalDay(
  day: { year: number; month: number; day: number },
  timeZone: string | null | undefined,
): Date {
  const zone = normalizeTimeZone(timeZone);
  const nextMidnight = zonedMidnight(addCalendarDays(day, 1), zone);
  return new Date(nextMidnight.getTime() - 1);
}

/** Turn a submitted date into the stored closing instant. */
export function normalizeValidThrough(
  value: Date | null | undefined,
  timeZone: string | null | undefined,
): Date | null | undefined {
  if (value == null) return value;
  if (Number.isNaN(value.getTime())) return undefined;
  if (!isUtcMidnight(value)) return value;
  return endOfLocalDay(
    {
      year: value.getUTCFullYear(),
      month: value.getUTCMonth() + 1,
      day: value.getUTCDate(),
    },
    timeZone,
  );
}

/** `YYYY-MM-DD` for the date input: the day the posting closes, workspace-local. */
export function validThroughToDateInput(
  value: Date | null | undefined,
  timeZone: string | null | undefined,
): string {
  if (!value) return "";
  return localDateKey(value, normalizeTimeZone(timeZone));
}

/** Parse a `YYYY-MM-DD` key into a UTC-midnight Date, or null if malformed. */
export function dateInputToValue(input: string): Date | null {
  const match = DAY_KEY.exec(input.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** True when the closing instant is behind us. */
export function isValidThroughPast(
  value: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  return Boolean(value) && value!.getTime() < now.getTime();
}
