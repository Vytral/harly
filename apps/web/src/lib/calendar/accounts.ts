import "server-only";

import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import {
  calendarBusyCache,
  db,
  interviewerAvailability,
  member,
  user,
  workspaceSettings,
} from "@harly/db";

import { safeErrorFields } from "@/features/integrations/health/model";
import {
  recordIntegrationFailure,
  recordIntegrationSuccess,
} from "@/features/integrations/health/repository";
import { FREE_BUSY_BATCH, getFreeBusyOfMany } from "@/lib/gcal/client";
import { getWorkspaceGCalConfig, recordGCalCallFailure } from "@/lib/gcal/config";
import { createLogger } from "@/lib/logger";
import {
  getOwnBusy,
  getSchedule,
  SCHEDULE_BATCH,
  SCHEDULE_DAYS,
} from "@/lib/outlook/calendar";
import { forgetAccountKind, outlookAccountKind } from "@/lib/outlook/account";
import { getWorkspaceOutlookConfig } from "@/lib/outlook/config";

import { blockProvider, providerBlocked } from "./backoff";
import { cachedRange, covers, FEED_CACHE_MS, FEED_STALE_MS, within } from "./feeds";
import type { Busy } from "./ics";
import { connectedAccounts } from "./writer";

/**
 * Members' busy time, only where the workspace turned it on and the member did
 * not refuse, read through the workspace's own Google or Microsoft
 * connection, asked with their account address. Only start and end are kept.
 * What the connection may not read is `unreadable`, never free.
 */

const log = createLogger("calendar-accounts");

const DAY_MS = 86_400_000;
/** Everything one provider is asked for, so a page never waits longer. */
const PROVIDER_TIMEOUT_MS = 8_000;
const GOOGLE_WINDOW_DAYS = 60;
const MAX_RANGE_DAYS = 400;

export type AccountProvider = "google" | "outlook";

export type AccountState = { source: AccountProvider } & (
  | { status: "ok" | "stale"; busy: Busy[] }
  | { status: "unreadable"; wasReadable: boolean }
);

type Range = { from: Date; to: Date };
type Database = Pick<typeof db, "select">;
type Person = { userId: string; email: string };
type Problem = "not_shared" | "rate_limited" | "unavailable";
/** Absent from the answer: this connection is no source for that person. */
type Answers = Map<string, { busy: Busy[] } | { problem: Problem }>;

function windows({ from, to }: Range, days: number): Range[] {
  const result: Range[] = [];
  for (let start = from.getTime(); start < to.getTime(); start += days * DAY_MS) {
    result.push({
      from: new Date(start),
      to: new Date(Math.min(to.getTime(), start + days * DAY_MS)),
    });
  }
  return result;
}

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

/** For a client that has no way to abort, such as the token exchange. */
function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

/** Adds one window's answer: one unreadable part makes the calendar unreadable. */
function merge(answers: Answers, userId: string, part: Busy[] | null) {
  const before = answers.get(userId);
  if (before && "problem" in before) return;
  answers.set(userId, part ? { busy: [...(before?.busy ?? []), ...part] } : { problem: "not_shared" });
}

const rateLimited = (error: unknown) => {
  const { status, reasons } = error as { status?: number; reasons?: readonly string[] };
  return status === 429 || Boolean(reasons?.some((reason) => /rateLimitExceeded/i.test(reason)));
};

async function askGoogle(workspaceId: string, people: Person[], range: Range): Promise<Answers> {
  const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  const config = await getWorkspaceGCalConfig(workspaceId);
  if (!config) throw new Error("Google Calendar is not usable");
  const answers: Answers = new Map();
  for (const group of chunks(people, FREE_BUSY_BATCH)) {
    for (const window of windows(range, GOOGLE_WINDOW_DAYS)) {
      const found = await bounded(
        getFreeBusyOfMany(config.oauth2Client, group.map((p) => p.email), window.from, window.to, signal),
        signal,
      );
      for (const person of group) {
        const calendar = found.get(person.email);
        merge(
          answers,
          person.userId,
          calendar && "busy" in calendar
            ? calendar.busy.map((block) => ({ start: new Date(block.start), end: new Date(block.end) }))
            : null,
        );
      }
    }
  }
  return answers;
}

async function askOutlook(workspaceId: string, people: Person[], range: Range): Promise<Answers> {
  const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  const config = await bounded(getWorkspaceOutlookConfig(workspaceId), signal);
  if (!config) throw new Error("Microsoft is not usable");
  const { outlook } = await connectedAccounts(db, workspaceId);
  const kind = await outlookAccountKind(workspaceId, config.accessToken, signal);
  const answers: Answers = new Map();
  if (kind === "personal") {
    // A personal account reads no one's calendar but its own.
    const own = outlook?.accountEmail?.toLowerCase();
    const self = people.filter((person) => person.email.toLowerCase() === own);
    for (const person of self) {
      for (const window of windows(range, SCHEDULE_DAYS)) {
        merge(answers, person.userId, await getOwnBusy(config.accessToken, window.from, window.to, signal));
      }
    }
    return answers;
  }
  for (const group of chunks(people, SCHEDULE_BATCH)) {
    for (const window of windows(range, SCHEDULE_DAYS)) {
      const found = await getSchedule(
        config.accessToken,
        group.map((person) => person.email),
        window.from,
        window.to,
        signal,
      );
      for (const person of group) {
        const calendar = found.get(person.email.toLowerCase());
        merge(answers, person.userId, calendar && "busy" in calendar ? calendar.busy : null);
      }
    }
  }
  return answers;
}

async function ask(
  workspaceId: string,
  provider: AccountProvider,
  people: Person[],
  range: Range,
): Promise<Answers> {
  const failed = (problem: Problem): Answers =>
    new Map(people.map((person) => [person.userId, { problem }]));
  const health = provider === "google" ? "gcal" : "outlook";
  const startedAt = new Date();
  try {
    if (range.to.getTime() - range.from.getTime() > MAX_RANGE_DAYS * DAY_MS) return failed("unavailable");
    if (await providerBlocked(workspaceId, provider)) return failed("rate_limited");
    const answers = await (provider === "google" ? askGoogle : askOutlook)(workspaceId, people, range);
    await recordIntegrationSuccess(workspaceId, health, { startedAt });
    return answers;
  } catch (error) {
    log.warn({ provider, err: safeErrorFields(error) }, "free/busy could not be read");
    if (rateLimited(error)) {
      await blockProvider(workspaceId, provider, (error as { retryAfterSec?: number | null }).retryAfterSec ?? null);
    }
    // Reading never disconnects Microsoft: a calendar write or the refresh does.
    if (provider === "google") await recordGCalCallFailure(workspaceId, error);
    else await recordIntegrationFailure(workspaceId, health, error);
    return failed(rateLimited(error) ? "rate_limited" : "unavailable");
  }
}

type Cached = typeof calendarBusyCache.$inferSelect;

/** What the last reads allow saying about a range, without asking. */
function fromCache(
  provider: AccountProvider,
  row: Cached | undefined,
  range: Range,
  now: Date,
): AccountState {
  const age = row?.lastOkAt ? now.getTime() - row.lastOkAt.getTime() : Infinity;
  if (!row || age >= FEED_STALE_MS || !covers({ from: row.rangeStart, to: row.rangeEnd }, range)) {
    return { source: provider, status: "unreadable", wasReadable: Boolean(row?.lastOkAt) };
  }
  const busy = row.busy.map((block) => ({ start: new Date(block.start), end: new Date(block.end) }));
  const current = !row.lastErrorCode && age < FEED_CACHE_MS;
  return { source: provider, status: current ? "ok" : "stale", busy: within(busy, range) };
}

async function record(input: {
  workspaceId: string;
  userId: string;
  provider: AccountProvider;
  startedAt: Date;
  range: Range;
  outcome: { busy: Busy[] } | { problem: Problem };
}): Promise<boolean> {
  const { workspaceId, userId, provider, startedAt, range, outcome } = input;
  const ok = "busy" in outcome;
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
  // A read that was under way while somebody refused, or the workspace turned
  // reading off, leaves nothing behind: both locks are the ones those saves take.
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`availability:${workspaceId}:${userId}`}, 0))`,
    );
    const [settings] = await tx
      .select({ reads: workspaceSettings.readMemberCalendars })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .for("share");
    const [own] = await tx
      .select({ shares: interviewerAvailability.checkExternal })
      .from(interviewerAvailability)
      .where(
        and(
          eq(interviewerAvailability.workspaceId, workspaceId),
          eq(interviewerAvailability.userId, userId),
        ),
      );
    if (settings?.reads !== true || own?.shares === false) return false;
    await tx
    .insert(calendarBusyCache)
    .values({
      workspaceId,
      userId,
      provider,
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

/** Once per outage, and only when it is this person's calendar that stopped. */
async function tellOwner(workspaceId: string, userId: string, row: Cached): Promise<void> {
  // Loaded when needed: reading a calendar should not pull in email delivery.
  const { notify } = await import("@/features/comms/notify");
  await notify({
    workspaceId,
    actorUserId: null,
    surface: "system",
    event: { kind: "team", type: "interview.update", recipients: [userId], ownRecord: true },
    notificationType: "interview.calendar_unreadable",
    dedupeKey: `calendar-account:${row.id}:${row.lastOkAt?.toISOString()}`,
    copy: { key: "calendarAccountUnreadable" },
    href: "/account#interview-availability",
  });
}

const running = new Map<string, Promise<Answers | null>>();

async function refresh(input: {
  workspaceId: string;
  provider: AccountProvider;
  people: Person[];
  range: Range;
  now: Date;
  rows: Map<string, Cached>;
}): Promise<Map<string, AccountState>> {
  const { workspaceId, provider, people, range, now, rows } = input;
  const cache = cachedRange(now);
  const wanted = covers(cache, range)
    ? cache
    : { from: new Date(range.from.getTime() - 2 * DAY_MS), to: new Date(range.to.getTime() + 2 * DAY_MS) };
  const ids = people.map((person) => person.userId).sort();
  const key = `${provider}:${workspaceId}:${ids.join(",")}:${wanted.from.getTime()}:${wanted.to.getTime()}`;
  let pending = running.get(key);
  if (!pending) {
    pending = (async () => {
      const answers = await ask(workspaceId, provider, people, wanted);
      for (const [userId, outcome] of [...answers]) {
        const kept = await record({ workspaceId, userId, provider, startedAt: now, range: wanted, outcome });
        // Refused while it was being read: neither used nor announced.
        if (!kept) answers.delete(userId);
      }
      return answers;
    })().finally(() => running.delete(key));
    running.set(key, pending);
  }
  const answers = await pending;
  const states = new Map<string, AccountState>();
  for (const person of people) {
    const outcome = answers?.get(person.userId);
    if (!outcome) continue;
    if ("busy" in outcome) {
      states.set(person.userId, { source: provider, status: "ok", busy: within(outcome.busy, range) });
      continue;
    }
    const row = rows.get(`${provider}:${person.userId}`);
    const state = fromCache(provider, row && { ...row, lastErrorCode: outcome.problem }, range, now);
    states.set(person.userId, state);
    if (outcome.problem === "not_shared" && state.status === "unreadable" && state.wasReadable) {
      await tellOwner(workspaceId, person.userId, row!).catch(() =>
        log.error({ workspaceId }, "calendar notice failed"),
      );
    }
  }
  return states;
}

/**
 * Each requested active member's calendars as the connections can read them.
 * With `cached`, a database (a transaction, during a booking) is read and no
 * provider is asked.
 */
export async function readAccountCalendars(input: {
  workspaceId: string;
  userIds: string[];
  from: Date;
  to: Date;
  now?: Date;
  maxAgeMs?: number;
  cached?: Database;
}): Promise<Map<string, AccountState[]>> {
  const result = new Map<string, AccountState[]>();
  const { workspaceId, userIds } = input;
  if (isDemoMode() || userIds.length === 0) return result;
  const database = input.cached ?? db;
  const accounts = await connectedAccounts(database, workspaceId);
  if (!accounts.readMembers) return result;
  const providers: AccountProvider[] = [
    ...(accounts.google ? (["google"] as const) : []),
    ...(accounts.outlook ? (["outlook"] as const) : []),
  ];
  if (providers.length === 0) return result;

  const people = await database
    .select({ userId: member.userId, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(
      interviewerAvailability,
      and(
        eq(interviewerAvailability.workspaceId, member.organizationId),
        eq(interviewerAvailability.userId, member.userId),
      ),
    )
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, userIds),
        // Whoever refused is not named to a provider, cached or told anything.
        or(isNull(interviewerAvailability.checkExternal), eq(interviewerAvailability.checkExternal, true)),
      ),
    );
  if (people.length === 0) return result;
  const rows = new Map(
    (
      await database
        .select()
        .from(calendarBusyCache)
        .where(
          and(
            eq(calendarBusyCache.workspaceId, workspaceId),
            inArray(calendarBusyCache.userId, people.map((p) => p.userId)),
            inArray(calendarBusyCache.provider, providers),
          ),
        )
    ).map((row) => [`${row.provider}:${row.userId}`, row]),
  );

  const now = input.now ?? new Date();
  const maxAge = input.maxAgeMs ?? FEED_CACHE_MS;
  const range = { from: input.from, to: input.to };
  const add = (userId: string, state: AccountState) =>
    result.set(userId, [...(result.get(userId) ?? []), state]);

  await Promise.all(
    providers.map(async (provider) => {
      const due: Person[] = [];
      for (const person of people) {
        const row = rows.get(`${provider}:${person.userId}`);
        // A failure is remembered as long as an answer: one call per range of time.
        const answered =
          row &&
          now.getTime() - row.fetchedAt.getTime() < maxAge &&
          (row.lastErrorCode || covers({ from: row.rangeStart, to: row.rangeEnd }, range));
        if (!input.cached && !answered) {
          due.push(person);
          continue;
        }
        const state = fromCache(provider, row, range, now);
        add(
          person.userId,
          answered && !row.lastErrorCode && state.status === "stale" ? { ...state, status: "ok" } : state,
        );
      }
      if (due.length === 0) return;
      const states = await refresh({ workspaceId, provider, people: due, range, now, rows });
      for (const [userId, state] of states) add(userId, state);
    }),
  );
  return result;
}

/** After a connection is changed or removed, what it read says nothing any more. */
export async function clearAccountCache(workspaceId: string, provider: AccountProvider): Promise<void> {
  await db
    .delete(calendarBusyCache)
    .where(
      and(eq(calendarBusyCache.workspaceId, workspaceId), eq(calendarBusyCache.provider, provider)),
    );
  if (provider === "outlook") forgetAccountKind(workspaceId);
}
