import "server-only";

import { eq, sql } from "drizzle-orm";

import { db, rateLimitBuckets } from "@harly/db";

/**
 * A provider that answered 429 is left alone until it said so, by every
 * process: the time is kept in the shared bucket table.
 */

type Provider = "google" | "outlook";

const DEFAULT_WAIT_SEC = 60;
const MAX_WAIT_SEC = 3600;

const keyOf = (workspaceId: string, provider: Provider) => `calendar-backoff:${provider}:${workspaceId}`;

export async function blockProvider(
  workspaceId: string,
  provider: Provider,
  retryAfterSec: number | null,
  now = new Date(),
): Promise<void> {
  const seconds = Math.min(MAX_WAIT_SEC, Math.max(1, retryAfterSec ?? DEFAULT_WAIT_SEC));
  const resetAt = new Date(now.getTime() + seconds * 1000);
  await db
    .insert(rateLimitBuckets)
    .values({ key: keyOf(workspaceId, provider), count: 1, resetAt, updatedAt: now })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: { resetAt: sql`greatest(${rateLimitBuckets.resetAt}, ${resetAt.toISOString()}::timestamptz)`, updatedAt: now },
    });
}

export async function providerBlocked(
  workspaceId: string,
  provider: Provider,
  now = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({ resetAt: rateLimitBuckets.resetAt })
    .from(rateLimitBuckets)
    .where(eq(rateLimitBuckets.key, keyOf(workspaceId, provider)));
  return Boolean(row && row.resetAt > now);
}
