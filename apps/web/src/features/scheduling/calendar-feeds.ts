import "server-only";

import { and, eq } from "drizzle-orm";

import { calendarBusyCache, calendarFeeds, db, member, type CalendarFeed } from "@harly/db";

import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { logAuditEvent } from "@/lib/audit-log";
import { feedsSupported, normalizeFeedUrl } from "@/lib/calendar/feed-fetch";
import {
  cachedRange,
  loadBusy,
  memberTimeZone,
  problemOf,
  recordRead,
  type FeedProblem,
} from "@/lib/calendar/feeds";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { enforcePersistentRateLimit, rateLimitResultFromError } from "@/server/api/ratelimit";

import type { CalendarFeedCheck, CalendarFeedError, CalendarFeedView } from "./calendar-feed-shared";

/**
 * A member's own calendar feed. Every function acts on the caller's feed only:
 * nobody can read, test or remove another person's.
 */

export class CalendarFeedFailure extends Error {
  constructor(readonly code: CalendarFeedError) {
    super(code);
    this.name = "CalendarFeedFailure";
  }
}

export type CalendarFeedContext = { workspaceId: string; actorUserId: string };

const PREVIEW_DAYS = 14;

async function authorize({ workspaceId, actorUserId }: CalendarFeedContext): Promise<void> {
  const [active] = await db
    .select({ id: member.id })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, actorUserId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  const permissions = active ? await getMemberPermissions(workspaceId, actorUserId) : [];
  if (!permissions.includes("interviews:manage") && !permissions.includes("interviews:feedback")) {
    throw new CalendarFeedFailure("forbidden");
  }
}

/** Testing fetches whatever address it is given, so it is not free to repeat. */
async function limit({ workspaceId, actorUserId }: CalendarFeedContext): Promise<void> {
  try {
    await enforcePersistentRateLimit(`calendar-feed:${workspaceId}:${actorUserId}`, {
      limit: 10,
      windowMs: 60_000,
    });
  } catch (error) {
    if (rateLimitResultFromError(error)) throw new CalendarFeedFailure("rate_limited");
    throw error;
  }
}

async function ownFeed({ workspaceId, actorUserId }: CalendarFeedContext): Promise<CalendarFeed | null> {
  const [feed] = await db
    .select()
    .from(calendarFeeds)
    .where(and(eq(calendarFeeds.workspaceId, workspaceId), eq(calendarFeeds.userId, actorUserId)));
  return feed ?? null;
}

async function view(ctx: CalendarFeedContext): Promise<CalendarFeedView> {
  const feed = await ownFeed(ctx);
  return {
    supported: feedsSupported(),
    feed: feed
      ? {
          lastOkAt: feed.lastOkAt?.toISOString() ?? null,
          problem: feed.lastError as FeedProblem | null,
        }
      : null,
  };
}

function upcoming(busy: { start: Date; end: Date }[], now: Date): number {
  const until = now.getTime() + PREVIEW_DAYS * 86_400_000;
  return busy.filter((block) => block.end > now && block.start.getTime() < until).length;
}

/** Downloads an address once. Only the code of a failure leaves this function. */
async function read(ctx: CalendarFeedContext, url: string, now: Date) {
  const timeZone = await memberTimeZone(ctx.workspaceId, ctx.actorUserId);
  try {
    return await loadBusy({ url: normalizeFeedUrl(url), timeZone, range: cachedRange(now) });
  } catch (error) {
    throw new CalendarFeedFailure(problemOf(error));
  }
}

export async function getCalendarFeed(ctx: CalendarFeedContext): Promise<CalendarFeedView> {
  await authorize(ctx);
  return view(ctx);
}

/** Try an address without saving it. */
export async function testCalendarFeed(
  ctx: CalendarFeedContext,
  url: string,
): Promise<CalendarFeedCheck> {
  await authorize(ctx);
  await limit(ctx);
  const now = new Date();
  const busy = await read(ctx, url, now);
  return { view: await view(ctx), blocks: upcoming(busy, now) };
}

/** Add or replace the feed. An address that cannot be read is not saved. */
export async function saveCalendarFeed(
  ctx: CalendarFeedContext,
  url: string,
): Promise<CalendarFeedCheck> {
  await authorize(ctx);
  await limit(ctx);
  const now = new Date();
  const busy = await read(ctx, url, now);
  const secret = encryptSecret(normalizeFeedUrl(url));
  const values = {
    urlCiphertext: secret.ciphertext,
    urlIv: secret.iv,
    urlTag: secret.tag,
    lastOkAt: now,
    lastError: null,
    updatedAt: new Date(),
  };
  const feed = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(calendarFeeds)
      .values({ workspaceId: ctx.workspaceId, userId: ctx.actorUserId, ...values })
      .onConflictDoUpdate({
        target: [calendarFeeds.workspaceId, calendarFeeds.userId],
        set: values,
      })
      .returning();
    // What the previous address said is not true of this one.
    await tx
      .delete(calendarBusyCache)
      .where(
        and(
          eq(calendarBusyCache.workspaceId, ctx.workspaceId),
          eq(calendarBusyCache.userId, ctx.actorUserId),
          eq(calendarBusyCache.provider, "ics_feed"),
        ),
      );
    return row!;
  });
  await recordRead({ feed, startedAt: now, range: cachedRange(now), outcome: { busy } });
  await logAuditEvent({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorUserId,
    action: "calendar_feed.saved",
    resourceType: "calendar_feed",
    resourceId: feed.id,
    severity: "info",
  });
  return { view: await view(ctx), blocks: upcoming(busy, now) };
}

/** Read the saved feed now. A failure is kept on the feed and reported. */
export async function checkCalendarFeed(ctx: CalendarFeedContext): Promise<CalendarFeedCheck> {
  await authorize(ctx);
  await limit(ctx);
  const feed = await ownFeed(ctx);
  if (!feed) throw new CalendarFeedFailure("not_found");
  const now = new Date();
  const range = cachedRange(now);
  try {
    const url = decryptSecret({ ciphertext: feed.urlCiphertext, iv: feed.urlIv, tag: feed.urlTag });
    const busy = await read(ctx, url, now);
    await recordRead({ feed, startedAt: now, range, outcome: { busy } });
    return { view: await view(ctx), blocks: upcoming(busy, now) };
  } catch (error) {
    const problem = error instanceof CalendarFeedFailure ? (error.code as FeedProblem) : "unreachable";
    await recordRead({ feed, startedAt: now, range, outcome: { problem } });
    throw new CalendarFeedFailure(problem);
  }
}

export async function removeCalendarFeed(ctx: CalendarFeedContext): Promise<CalendarFeedView> {
  await authorize(ctx);
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(calendarFeeds)
      .where(
        and(
          eq(calendarFeeds.workspaceId, ctx.workspaceId),
          eq(calendarFeeds.userId, ctx.actorUserId),
        ),
      )
      .returning({ id: calendarFeeds.id });
    await tx
      .delete(calendarBusyCache)
      .where(
        and(
          eq(calendarBusyCache.workspaceId, ctx.workspaceId),
          eq(calendarBusyCache.userId, ctx.actorUserId),
          eq(calendarBusyCache.provider, "ics_feed"),
        ),
      );
    return row;
  });
  if (removed) {
    await logAuditEvent({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      action: "calendar_feed.removed",
      resourceType: "calendar_feed",
      resourceId: removed.id,
      severity: "info",
    });
  }
  return view(ctx);
}
