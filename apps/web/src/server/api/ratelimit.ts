import "server-only";

import { sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, rateLimitBuckets } from "@harly/db";

import { getClientIp } from "@/server/security/client-ip";

/**
 * Rate limiting. Fixed-window counters, pluggable store:
 *
 * - `MemoryStore` (default): correct for a single instance , the default
 *   self-host topology. Zero dependencies.
 * - `DatabaseStore`: shared across instances (horizontal scaling / multiple
 *   server processes) using the existing Postgres, with row-level locking so
 *   the window is enforced atomically. Enable with `RATE_LIMIT_STORE=database`.
 */
type Bucket = { count: number; resetAt: number };

/** Quota state for the request that just consumed a slot. */
export type RateLimitResult = {
  limit: number;
  remaining: number;
  resetAt: number;
};

type RateLimitErrorDetails = { rateLimit: RateLimitResult };

export interface RateLimitStore {
  /** Consume one slot for `key`; throws `ApiError.rateLimited` when exhausted. */
  consume(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult>;
}

export type RateLimitOptions = {
  /** Max requests allowed within the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
};

const RATE_LIMITED_MESSAGE =
  "Rate limit exceeded. Slow down and try again shortly.";

function rateLimitExceeded(limit: number, resetAt: number): ApiError {
  return new ApiError("rate_limited", RATE_LIMITED_MESSAGE, {
    rateLimit: { limit, remaining: 0, resetAt },
  } satisfies RateLimitErrorDetails);
}

/** Read quota state attached to a rate-limit rejection, if present. */
export function rateLimitResultFromError(
  error: unknown,
): RateLimitResult | null {
  if (!(error instanceof ApiError) || error.code !== "rate_limited")
    return null;
  const details = error.details;
  if (!details || typeof details !== "object" || !("rateLimit" in details)) {
    return null;
  }
  const value = details.rateLimit;
  if (!value || typeof value !== "object") {
    return null;
  }
  const rateLimit = value as Record<string, unknown>;
  if (
    typeof rateLimit.limit !== "number" ||
    typeof rateLimit.remaining !== "number" ||
    typeof rateLimit.resetAt !== "number"
  ) {
    return null;
  }
  return rateLimit as RateLimitResult;
}

/** Hard ceiling on live buckets so a key-spraying caller cannot grow memory. */
const MEMORY_STORE_MAX_BUCKETS = 10_000;
/** Expired buckets are swept at most this often. */
const MEMORY_STORE_SWEEP_INTERVAL_MS = 60_000;

export class MemoryStore implements RateLimitStore {
  private buckets = new Map<string, Bucket>();
  private lastSweepAt = 0;

  /** Number of buckets currently held (test/diagnostic aid). */
  get size(): number {
    return this.buckets.size;
  }

  /** Drop expired buckets; if still over the cap, drop the oldest-inserted
  // down to 90% of the cap so the full scan is amortised. */
  private sweep(now: number) {
    this.lastSweepAt = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    // Maps iterate in insertion order, so the first keys are the oldest.
    for (const key of this.buckets.keys()) {
      if (this.buckets.size < MEMORY_STORE_MAX_BUCKETS * 0.9) break;
      this.buckets.delete(key);
    }
  }

  async consume(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult> {
    const now = Date.now();
    if (
      now - this.lastSweepAt >= MEMORY_STORE_SWEEP_INTERVAL_MS ||
      this.buckets.size >= MEMORY_STORE_MAX_BUCKETS
    ) {
      this.sweep(now);
    }
    const existing = this.buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowMs;
      this.buckets.set(key, { count: 1, resetAt });
      return { limit, remaining: limit - 1, resetAt };
    }

    if (existing.count >= limit) {
      throw rateLimitExceeded(limit, existing.resetAt);
    }

    existing.count += 1;
    return {
      limit,
      remaining: limit - existing.count,
      resetAt: existing.resetAt,
    };
  }
}

export class DatabaseStore implements RateLimitStore {
  /**
   * One atomic upsert per hit: a fresh or expired bucket restarts at 1, a live
   * one increments. A read-then-write transaction let concurrent first hits of
   * a window each insert `count: 1` and be admitted while only one was counted.
   * Rejected hits still increment, which only makes the window stricter.
   */
  async consume(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult> {
    const now = new Date();
    const freshResetAt = new Date(now.getTime() + windowMs);
    // Raw sql fragments bypass the column mapper, so pass timestamps as text.
    const nowSql = sql`${now.toISOString()}::timestamptz`;
    const freshResetAtSql = sql`${freshResetAt.toISOString()}::timestamptz`;
    const expired = sql`${rateLimitBuckets.resetAt} <= ${nowSql}`;
    const [row] = await db
      .insert(rateLimitBuckets)
      .values({ key, count: 1, resetAt: freshResetAt })
      .onConflictDoUpdate({
        target: rateLimitBuckets.key,
        set: {
          count: sql`CASE WHEN ${expired} THEN 1 ELSE ${rateLimitBuckets.count} + 1 END`,
          resetAt: sql`CASE WHEN ${expired} THEN ${freshResetAtSql} ELSE ${rateLimitBuckets.resetAt} END`,
          updatedAt: now,
        },
      })
      .returning({ count: rateLimitBuckets.count, resetAt: rateLimitBuckets.resetAt });

    const resetAt = row.resetAt.getTime();
    if (row.count > limit) {
      throw rateLimitExceeded(limit, resetAt);
    }
    return { limit, remaining: limit - row.count, resetAt };
  }
}

const memoryStore = new MemoryStore();
const databaseStore = new DatabaseStore();

function defaultStore(): RateLimitStore {
  return process.env.RATE_LIMIT_STORE === "database"
    ? databaseStore
    : memoryStore;
}

/**
 * Consumes one slot for `key` within `options`. Throws `ApiError.rateLimited()`
 * when the window is exhausted. Returns the remaining quota otherwise.
 */
export function enforceRateLimit(
  key: string,
  options: RateLimitOptions,
  store: RateLimitStore = defaultStore(),
): Promise<RateLimitResult> {
  return store.consume(key, options.limit, options.windowMs);
}

/**
 * Like `enforceRateLimit`, but always on the Postgres-backed store regardless
 * of RATE_LIMIT_STORE, for budgets that must survive restarts/redeploys.
 */
export function enforcePersistentRateLimit(
  key: string,
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  return enforceRateLimit(key, options, databaseStore);
}

/**
 * Best-effort client IP from proxy headers. Delegates to the shared resolver in
 * `server/security/client-ip` (rightmost untrusted `x-forwarded-for` hop; see
 * that file for the trust model and TRUSTED_PROXY_IPS).
 */
export function clientIp(request: Request): string {
  return getClientIp(request);
}
