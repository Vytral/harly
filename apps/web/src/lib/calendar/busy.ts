import "server-only";

import type { db } from "@harly/db";

import { readAccountCalendars, type AccountProvider } from "./accounts";
import { readFeeds } from "./feeds";
import type { Busy } from "./ics";

/** Everything Harly can read of a member's own calendars, put together. */

export type CalendarSource = { source: AccountProvider | "ics_feed" } & (
  | { status: "ok" | "stale"; busy: Busy[] }
  | { status: "unreadable"; wasReadable: boolean }
);

export type CombinedCalendar =
  | { status: "ok" | "stale"; busy: Busy[] }
  /** `busy` is what the readable sources do say; the rest is not known. */
  | { status: "unreadable"; wasReadable: boolean; busy: Busy[] }
  | { status: "not_connected" };

/**
 * A connection that never could read someone says nothing about them when
 * another source can. Otherwise one source that cannot be read leaves the whole
 * time unknown.
 */
export function relevantSources(sources: CalendarSource[]): CalendarSource[] {
  if (!sources.some((source) => source.status !== "unreadable")) return sources;
  return sources.filter(
    (source) => source.status !== "unreadable" || source.wasReadable || source.source === "ics_feed",
  );
}

export function combineCalendars(all: CalendarSource[]): CombinedCalendar {
  const sources = relevantSources(all);
  if (sources.length === 0) return { status: "not_connected" };
  const busy = sources.flatMap((source) => (source.status === "unreadable" ? [] : source.busy));
  const unknown = sources.filter((source) => source.status === "unreadable");
  if (unknown.length > 0) {
    return { status: "unreadable", wasReadable: unknown.some((s) => s.wasReadable), busy };
  }
  return { status: sources.some((s) => s.status === "stale") ? "stale" : "ok", busy };
}

/** The sources of every requested member; members with none are absent. */
export async function readCalendars(input: {
  workspaceId: string;
  userIds: string[];
  from: Date;
  to: Date;
  now?: Date;
  maxAgeMs?: number;
  cached?: Pick<typeof db, "select">;
}): Promise<Map<string, CalendarSource[]>> {
  const [feeds, accounts] = await Promise.all([readFeeds(input), readAccountCalendars(input)]);
  const result = new Map<string, CalendarSource[]>(accounts);
  for (const [userId, state] of feeds) {
    result.set(userId, [...(result.get(userId) ?? []), { source: "ics_feed", ...state }]);
  }
  return result;
}
