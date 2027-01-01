import "server-only";

import { and, eq, inArray, isNotNull, isNull, lt, lte, ne } from "drizzle-orm";

import {
  calendarBusyCache,
  calendarFeeds,
  db,
  interviewerAvailability,
  member,
  user,
  workspaceSettings,
  type CalendarFeed,
} from "@harly/db";

import { resolveTimeZone } from "@/features/scheduling/availability-shared";
import { decryptSecret } from "@/lib/crypto";
import { createLogger } from "@/lib/logger";

import { FeedError, fetchFeed, type FeedErrorCode, type FeedValidators } from "./feed-fetch";
import { IcsError, icsBusy, type Busy, type IcsErrorCode } from "./ics";

/**
 * Busy time from members' private calendar addresses. Only start and end are
 * ever kept. Nothing here may log an address, a file or a network error.
 */

const log = createLogger("calendar-feed");

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
export const FEED_CACHE_MS = 5 * MINUTE_MS;
/** How long the last good read stands in for a feed that stopped answering. */
export const FEED_STALE_MS = 6 * 3_600_000;
/** Cached around now: past the longest booking window and its margins. */
const BEHIND_DAYS = 10;
const AHEAD_DAYS = 100;
const MAX_RANGE_DAYS = 400;
const PROVIDER = "ics_feed" as const;

export type FeedProblem = FeedErrorCode | IcsErrorCode;

export type FeedState =
  | { status: "ok" | "stale"; busy: Busy[] }
  | { status: "unreadable"; wasReadable: boolean };

type Database = Pick<typeof db, "select">;
type Range = { from: Date; to: Date };

export function problemOf(error: unknown): FeedProblem {
  return error instanceof FeedError || error instanceof IcsError ? error.code : "unreachable";
}

export function cachedRange(now: Date): Range {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return {
    from: new Date(today - BEHIND_DAYS * DAY_MS),
    to: new Date(today + AHEAD_DAYS * DAY_MS),
  };
}

export const covers = (range: Range, { from, to }: Range) => range.from <= from && range.to >= to;

/** The last parsed version, so an unchanged file is not downloaded again. */
const versions = new Map<string, { validators: FeedValidators; busy: Busy[]; range: Range }>();
const MAX_VERSIONS = 500;

/** One download and parse of an address over a range, or the unchanged last one. */
export async function loadBusy(input: {
  url: string;
  timeZone: string;
  range: Range;
  /** Identifies the saved feed; without it nothing is remembered. */
  key?: string;
}): Promise<Busy[]> {
  const known = input.key ? versions.get(input.key) : undefined;
  const usable = known && covers(known.range, input.range) ? known : undefined;
  const response = await fetchFeed(input.url, usable?.validators ?? null);
  if (response.status === "not_modified") return usable!.busy;
  const busy = icsBusy(response.text, { ...input.range, timeZone: input.timeZone });
  if (input.key) {
    versions.delete(input.key);
    const { etag, lastModified } = response.validators;
    if (etag || lastModified) {
      versions.set(input.key, { validators: response.validators, busy, range: input.range });
      if (versions.size > MAX_VERSIONS) versions.delete(versions.keys().next().value!);
    }
  }
  return busy;
}

/** The zone floating and all-day times of a member's calendar are read in. */
export async function memberTimeZone(workspaceId: string, userId: string): Promise<string> {
  const [row] = await db
    .select({
      own: interviewerAvailability.timeZone,
      profile: user.timezone,
      workspace: workspaceSettings.timezone,
    })
    .from(user)
    .leftJoin(
      interviewerAvailability,
      and(
        eq(interviewerAvailability.workspaceId, workspaceId),
        eq(interviewerAvailability.userId, user.id),
      ),
    )
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, workspaceId))
    .where(eq(user.id, userId));
  return resolveTimeZone({ own: row?.own, profile: row?.profile, workspace: row?.workspace }).timeZone;
}

type Owned = { feed: CalendarFeed; timeZone: string };

/** Feeds of active members only: a suspended member's address is not fetched. */
async function feedsOf(database: Database, workspaceId: string, userIds: string[]): Promise<Owned[]> {
  if (userIds.length === 0) return [];
  const rows = await database
    .select({
      feed: calendarFeeds,
      own: interviewerAvailability.timeZone,
      profile: user.timezone,
      workspace: workspaceSettings.timezone,
    })
    .from(calendarFeeds)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, calendarFeeds.workspaceId),
        eq(member.userId, calendarFeeds.userId),
        eq(member.status, "active"),
      ),
    )
    .innerJoin(user, eq(user.id, calendarFeeds.userId))
    .leftJoin(
      interviewerAvailability,
      and(
        eq(interviewerAvailability.workspaceId, calendarFeeds.workspaceId),
        eq(interviewerAvailability.userId, calendarFeeds.userId),
      ),
    )
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, calendarFeeds.workspaceId))
    .where(and(eq(calendarFeeds.workspaceId, workspaceId), inArray(calendarFeeds.userId, userIds)));
  return rows.map((row) => ({
    feed: row.feed,
    timeZone: resolveTimeZone({ own: row.own, profile: row.profile, workspace: row.workspace }).timeZone,
  }));
}

type Cached = typeof calendarBusyCache.$inferSelect;

export const within = (busy: Busy[], { from, to }: Range) =>
  busy.filter((block) => block.end > from && block.start < to);

const stored = (row: Cached): Busy[] =>
  row.busy.map((block) => ({ start: new Date(block.start), end: new Date(block.end) }));

/** What the last reads allow saying about a range, without asking the feed. */
function fromCache(feed: CalendarFeed, row: Cached | undefined, range: Range, now: Date): FeedState {
  const age = row?.lastOkAt ? now.getTime() - row.lastOkAt.getTime() : Infinity;
  if (!row || age >= FEED_STALE_MS || !covers({ from: row.rangeStart, to: row.rangeEnd }, range)) {
    return { status: "unreadable", wasReadable: feed.lastOkAt !== null };
  }
  const current = !row.lastErrorCode && age < FEED_CACHE_MS;
  return { status: current ? "ok" : "stale", busy: within(stored(row), range) };
}

async function cacheRows(database: Database, workspaceId: string, userIds: string[]) {
  const rows = userIds.length
    ? await database
        .select()
        .from(calendarBusyCache)
        .where(
          and(
            eq(calendarBusyCache.workspaceId, workspaceId),
            eq(calendarBusyCache.provider, PROVIDER),
            inArray(calendarBusyCache.userId, userIds),
          ),
        )
    : [];
  return new Map(rows.map((row) => [row.userId, row]));
}

/**
 * Keeps the outcome of one read, unless the address was replaced or removed
 * while it ran, or a later read already landed.
 */
export async function recordRead(input: {
  feed: CalendarFeed;
  startedAt: Date;
  range: Range;
  outcome: { busy: Busy[] } | { problem: FeedProblem };
}): Promise<boolean> {
  const { feed, startedAt, range, outcome } = input;
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ iv: calendarFeeds.urlIv })
      .from(calendarFeeds)
      .where(eq(calendarFeeds.id, feed.id))
      .for("update");
    if (current?.iv !== feed.urlIv) return false;
    const ok = "busy" in outcome;
    await tx
      .update(calendarFeeds)
      .set(
        ok
          ? { lastOkAt: startedAt, lastError: null, updatedAt: new Date() }
          : { lastError: outcome.problem, updatedAt: new Date() },
      )
      .where(eq(calendarFeeds.id, feed.id));
    // A range away from now would push the cached one out.
    if (ok && !covers(range, cachedRange(startedAt))) return true;
    const read = ok
      ? {
          rangeStart: range.from,
          rangeEnd: range.to,
          busy: outcome.busy.map((block) => ({
            start: block.start.toISOString(),
            end: block.end.toISOString(),
          })),
          lastOkAt: startedAt,
          lastErrorCode: null,
        }
      : { lastErrorCode: outcome.problem };
    await tx
      .insert(calendarBusyCache)
      .values({
        workspaceId: feed.workspaceId,
        userId: feed.userId,
        provider: PROVIDER,
        rangeStart: range.from,
        rangeEnd: range.to,
        ...read,
        fetchedAt: startedAt,
      })
      .onConflictDoUpdate({
        target: [calendarBusyCache.workspaceId, calendarBusyCache.userId, calendarBusyCache.provider],
        set: { ...read, fetchedAt: startedAt },
        setWhere: lte(calendarBusyCache.fetchedAt, startedAt),
      });
    return true;
  });
}

/** Once per outage: the key changes only after the feed was read again. */
async function tellOwner(feed: CalendarFeed): Promise<void> {
  const since = feed.lastOkAt?.toISOString() ?? "never";
  // Loaded when needed: reading a calendar should not pull in email delivery.
  const { notify } = await import("@/features/comms/notify");
  await notify({
    workspaceId: feed.workspaceId,
    actorUserId: null,
    surface: "system",
    event: { kind: "team", type: "interview.update", recipients: [feed.userId], ownRecord: true },
    notificationType: "interview.calendar_unreadable",
    dedupeKey: `calendar-feed:${feed.id}:${feed.urlIv}:${since}`,
    copy: { key: "calendarFeedUnreadable" },
    href: "/account#calendar-feed",
  });
}

async function readOnce(owned: Owned, range: Range, now: Date, row: Cached | undefined): Promise<FeedState> {
  const { feed, timeZone } = owned;
  const cache = cachedRange(now);
  const inside = covers(cache, range);
  const wanted = inside
    ? cache
    : {
        from: new Date(range.from.getTime() - 2 * DAY_MS),
        to: new Date(range.to.getTime() + 2 * DAY_MS),
      };
  let outcome: { busy: Busy[] } | { problem: FeedProblem };
  try {
    if (wanted.to.getTime() - wanted.from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
      throw new IcsError("too_complex");
    }
    const url = decryptSecret({ ciphertext: feed.urlCiphertext, iv: feed.urlIv, tag: feed.urlTag });
    outcome = {
      busy: await loadBusy({
        url,
        timeZone,
        range: wanted,
        ...(inside ? { key: `${feed.id}:${feed.urlIv}:${timeZone}` } : {}),
      }),
    };
  } catch (error) {
    outcome = { problem: problemOf(error) };
    log.warn({ feedId: feed.id, code: outcome.problem }, "calendar feed could not be read");
  }
  const kept = await recordRead({ feed, startedAt: now, range: wanted, outcome });
  if ("busy" in outcome) return { status: "ok", busy: within(outcome.busy, range) };
  const state = fromCache(feed, row && { ...row, lastErrorCode: outcome.problem }, range, now);
  if (kept && state.status === "unreadable") {
    await tellOwner(feed).catch(() => log.error({ feedId: feed.id }, "calendar feed notice failed"));
  }
  return state;
}

const running = new Map<string, Promise<FeedState>>();

/**
 * The state of every requested member who has a feed; the others are absent.
 * With `cached`, a database (a transaction, during a booking) is read and
 * nothing is downloaded.
 */
export async function readFeeds(input: {
  workspaceId: string;
  userIds: string[];
  from: Date;
  to: Date;
  now?: Date;
  maxAgeMs?: number;
  cached?: Database;
}): Promise<Map<string, FeedState>> {
  const database = input.cached ?? db;
  const now = input.now ?? new Date();
  const maxAge = input.maxAgeMs ?? FEED_CACHE_MS;
  const range = { from: input.from, to: input.to };
  const owned = await feedsOf(database, input.workspaceId, input.userIds);
  const rows = await cacheRows(database, input.workspaceId, owned.map(({ feed }) => feed.userId));
  const states = await Promise.all(
    owned.map(async (entry): Promise<[string, FeedState]> => {
      const { feed } = entry;
      const row = rows.get(feed.userId);
      const recent = row && now.getTime() - row.fetchedAt.getTime() < maxAge;
      // A failure is remembered as long as an answer: one download per range of time.
      const answered =
        recent &&
        (row.lastErrorCode || covers({ from: row.rangeStart, to: row.rangeEnd }, range));
      if (input.cached || answered) {
        const state = fromCache(feed, row, range, now);
        // Within the cache's age a good read is current.
        return [
          feed.userId,
          answered && !row.lastErrorCode && state.status === "stale" ? { ...state, status: "ok" } : state,
        ];
      }
      const key = `${feed.id}:${feed.urlIv}:${range.from.getTime()}:${range.to.getTime()}`;
      let pending = running.get(key);
      if (!pending) {
        pending = readOnce(entry, range, now, row).finally(() => running.delete(key));
        running.set(key, pending);
      }
      return [feed.userId, await pending];
    }),
  );
  return new Map(states);
}

/** Cached blocks are only of use while they can stand in for a failing calendar. */
export async function pruneBusyCache(now = new Date()): Promise<number> {
  const old = new Date(now.getTime() - DAY_MS);
  const removed = await db
    .delete(calendarBusyCache)
    .where(
      and(
        eq(calendarBusyCache.provider, PROVIDER),
        lt(calendarBusyCache.fetchedAt, old),
      ),
    )
    .returning({ id: calendarBusyCache.id });
  const never = await db
    .delete(calendarBusyCache)
    .where(
      and(
        ne(calendarBusyCache.provider, PROVIDER),
        lt(calendarBusyCache.fetchedAt, old),
        isNull(calendarBusyCache.lastOkAt),
      ),
    )
    .returning({ id: calendarBusyCache.id });
  // A provider calendar keeps that it was readable (a feed keeps that on its own
  // row), not what was on it.
  await db
    .update(calendarBusyCache)
    .set({ busy: [] })
    .where(
      and(
        ne(calendarBusyCache.provider, PROVIDER),
        isNotNull(calendarBusyCache.lastOkAt),
        lt(calendarBusyCache.lastOkAt, old),
      ),
    );
  return removed.length + never.length;
}
