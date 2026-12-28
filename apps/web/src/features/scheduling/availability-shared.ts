/**
 * Interview hours: what is inherited from where, and what may be saved. Pure
 * and client-safe.
 */

import type { WeeklyAvailability } from "@harly/db";
import { z } from "zod";

import { isValidTimeZone, UTC_TIME_ZONE } from "@/features/reports/window";

import type { AvailabilityException } from "./slots";

export const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const satisfies readonly (keyof WeeklyAvailability)[];
export type Weekday = (typeof WEEKDAYS)[number];

export const DEFAULT_MAX_PER_DAY = 4;
export const MAX_RANGES_PER_DAY = 6;
export const MAX_EXCEPTIONS = 100;
export const MAX_EXCEPTION_DAYS = 366;
export const MAX_NOTE_LENGTH = 200;

export type HoursSource = "own" | "profile" | "workspace" | "default";
export type TimeZoneSource = "own" | "profile" | "workspace" | "utc";

export function emptyWeek(): WeeklyAvailability {
  return {
    monday: [],
    tuesday: [],
    wednesday: [],
    thursday: [],
    friday: [],
    saturday: [],
    sunday: [],
  };
}

export function defaultWeek(): WeeklyAvailability {
  const week = emptyWeek();
  for (const day of WEEKDAYS.slice(0, 5)) week[day] = [{ start: "09:00", end: "17:00" }];
  return week;
}

export function hasHours(week: WeeklyAvailability): boolean {
  return WEEKDAYS.some((day) => week[day].length > 0);
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export type DayProblem = "empty_range" | "overlap";

/** A range ending at or before its start runs into the next day. */
export function dayProblem(ranges: readonly { start: string; end: string }[]): DayProblem | null {
  if (ranges.some((range) => range.start === range.end)) return "empty_range";
  const spans = ranges
    .map((range) => {
      const start = minutesOf(range.start);
      const end = minutesOf(range.end);
      return [start, end > start ? end : end + 24 * 60] as const;
    })
    .sort((a, b) => a[0] - b[0]);
  return spans.some(([start], index) => index > 0 && start < spans[index - 1][1])
    ? "overlap"
    : null;
}

const START_TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const END_TIME = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/);

const dayRanges = z
  .array(
    z
      .strictObject({ start: START_TIME, end: END_TIME })
      // One way to write "until midnight".
      .transform((range) => (range.end === "00:00" ? { ...range, end: "24:00" } : range)),
  )
  .max(MAX_RANGES_PER_DAY)
  .superRefine((ranges, ctx) => {
    const problem = dayProblem(ranges);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

export const weeklySchema = z.strictObject(
  Object.fromEntries(WEEKDAYS.map((day) => [day, dayRanges])) as Record<Weekday, typeof dayRanges>,
);

const isoDate = z.iso.date();

export const exceptionSchema = z
  .strictObject({
    dateFrom: isoDate,
    dateTo: isoDate,
    kind: z.enum(["off", "extra"]),
    startMinute: z.number().int().min(0).max(1439).nullable(),
    endMinute: z.number().int().min(1).max(1440).nullable(),
    note: z
      .string()
      .trim()
      .max(MAX_NOTE_LENGTH)
      .nullable()
      .transform((note) => note || null),
  })
  .superRefine((value, ctx) => {
    const { dateFrom, dateTo, kind, startMinute, endMinute } = value;
    const days = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000;
    if (!(days >= 0 && days < MAX_EXCEPTION_DAYS)) {
      ctx.addIssue({ code: "custom", path: ["dateTo"], message: "date_range" });
    }
    const timed = startMinute !== null && endMinute !== null;
    if ((startMinute === null) !== (endMinute === null) || (kind === "extra" && !timed)) {
      ctx.addIssue({ code: "custom", path: ["startMinute"], message: "time_range" });
    } else if (timed && endMinute <= startMinute) {
      ctx.addIssue({ code: "custom", path: ["endMinute"], message: "time_range" });
    }
  });

export const availabilityInputSchema = z.strictObject({
  /** What the editor was opened with; a newer one refuses the save. */
  version: z.string().max(64),
  timeZone: z.string().refine(isValidTimeZone).nullable(),
  weekly: weeklySchema.nullable(),
  maxPerDay: z.number().int().min(1).max(20).nullable(),
  maxPerWeek: z.number().int().min(1).max(100).nullable(),
  exceptions: z.array(exceptionSchema).max(MAX_EXCEPTIONS),
  /** Only the person themselves can change it; left out, it stays. */
  checkExternal: z.boolean().optional(),
});
export type AvailabilityInput = z.input<typeof availabilityInputSchema>;

export const defaultHoursInputSchema = z.strictObject({
  version: z.string().max(64),
  /** Null restores Monday to Friday, 09:00 to 17:00. */
  weekly: weeklySchema.refine(hasHours, "no_hours").nullable(),
});
export type DefaultHoursInput = z.input<typeof defaultHoursInputSchema>;

/** Stored JSON as hours, or null when it is absent or not in a usable shape. */
function readWeek(value: unknown): WeeklyAvailability | null {
  const parsed = weeklySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Own interview hours, else the profile's weekly availability, else the
 * workspace default, else Monday to Friday. Own hours count even when every
 * day is off. An empty profile week is what saving the profile form without
 * hours stores, so it means "not set".
 */
export function resolveHours(stored: {
  own: unknown;
  profile: unknown;
  workspace: unknown;
}): { weekly: WeeklyAvailability; source: HoursSource } {
  const own = readWeek(stored.own);
  if (own) return { weekly: own, source: "own" };
  const profile = readWeek(stored.profile);
  if (profile && hasHours(profile)) return { weekly: profile, source: "profile" };
  const workspace = readWeek(stored.workspace);
  if (workspace && hasHours(workspace)) return { weekly: workspace, source: "workspace" };
  return { weekly: defaultWeek(), source: "default" };
}

export function resolveTimeZone(stored: {
  own: string | null | undefined;
  profile: string | null | undefined;
  workspace: string | null | undefined;
}): { timeZone: string; source: TimeZoneSource } {
  for (const source of ["own", "profile", "workspace"] as const) {
    const value = stored[source]?.trim();
    if (value && isValidTimeZone(value)) return { timeZone: value, source };
  }
  return { timeZone: UTC_TIME_ZONE, source: "utc" };
}

export type StoredException = AvailabilityException & { note: string | null };

/** What one person's editor shows. Time off notes are private to them and to interview managers. */
export type AvailabilityView = {
  userId: string;
  name: string;
  version: string;
  stored: {
    timeZone: string | null;
    weekly: WeeklyAvailability | null;
    maxPerDay: number | null;
    maxPerWeek: number | null;
    exceptions: StoredException[];
    /** Whether they let the workspace connection read their calendar. */
    checkExternal: boolean;
  };
  /** The workspace reads members' calendars through a connection right now. */
  workspaceReads: boolean;
  /** In force now. */
  hours: { weekly: WeeklyAvailability; source: HoursSource };
  zone: { timeZone: string; source: TimeZoneSource };
  /** What applies without their own hours and time zone. */
  inheritedHours: { weekly: WeeklyAvailability; source: HoursSource };
  inheritedZone: { timeZone: string; source: TimeZoneSource };
  /** What is read of their calendars; empty: nothing is checked. */
  calendars: { source: "google" | "outlook" | "ics_feed"; status: "ok" | "stale" | "unreadable" }[];
  /** Bookable spans for the preview interview, from what is saved. ISO instants. */
  preview: { startsAt: string; endsAt: string }[];
};

export type AvailabilityErrorCode = "forbidden" | "not_found" | "conflict" | "invalid";
export type AvailabilityResult<T> = { ok: true; data: T } | { ok: false; error: AvailabilityErrorCode };
