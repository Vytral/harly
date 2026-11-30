import { createHash } from "node:crypto";

import { and, eq, gt, sql } from "drizzle-orm";
import { APIError } from "better-auth/api";

import { db, rateLimitBuckets } from "@harly/db";

/**
 * Per-account failed-password counter for staff email + password sign-in.
 *
 * Better Auth's built-in limiter is keyed by client IP + path, so a botnet (or
 * one client rotating proxies) can try an unlimited number of passwords against
 * a single known account. This counts consecutive FAILED sign-ins per email
 * address, shared across instances via the existing `rate_limit_buckets` table,
 * and temporarily refuses further attempts for that address once the budget is
 * spent. A successful sign-in clears the counter.
 *
 * Trade-off: someone who knows an address can keep it locked for the window.
 * That is the usual price of an account counter; the lock only blocks password
 * sign-in (reset links, SSO and passkeys still work) and expires on its own.
 */
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;

export const THROTTLED_SIGN_IN_PATH = "/sign-in/email";

export interface LoginFailureStore {
  /** Failures recorded for `key` in the live window. */
  count(key: string): Promise<number>;
  /** Record one failure, starting a new window when the old one expired. */
  record(key: string, windowMs: number): Promise<void>;
  clear(key: string): Promise<void>;
}

export function loginFailureKey(email: string): string {
  const digest = createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 32);
  return `auth:loginfail:${digest}`;
}

export const databaseLoginFailureStore: LoginFailureStore = {
  async count(key) {
    const [row] = await db
      .select({ count: rateLimitBuckets.count })
      .from(rateLimitBuckets)
      .where(and(eq(rateLimitBuckets.key, key), gt(rateLimitBuckets.resetAt, new Date())))
      .limit(1);
    return row?.count ?? 0;
  },
  async record(key, windowMs) {
    const now = new Date();
    const fresh = new Date(now.getTime() + windowMs);
    const nowSql = sql`${now.toISOString()}::timestamptz`;
    const freshSql = sql`${fresh.toISOString()}::timestamptz`;
    const expired = sql`${rateLimitBuckets.resetAt} <= ${nowSql}`;
    await db
      .insert(rateLimitBuckets)
      .values({ key, count: 1, resetAt: fresh })
      .onConflictDoUpdate({
        target: rateLimitBuckets.key,
        set: {
          count: sql`CASE WHEN ${expired} THEN 1 ELSE ${rateLimitBuckets.count} + 1 END`,
          resetAt: sql`CASE WHEN ${expired} THEN ${freshSql} ELSE ${rateLimitBuckets.resetAt} END`,
          updatedAt: now,
        },
      });
  },
  async clear(key) {
    await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
  },
};

function emailFromBody(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const email = (body as { email?: unknown }).email;
  return typeof email === "string" && email.includes("@") ? email : null;
}

/** `hooks.before`: refuse the attempt while the account's budget is spent. */
export async function assertLoginNotLocked(
  input: { path: string | undefined; body: unknown },
  store: LoginFailureStore = databaseLoginFailureStore,
): Promise<void> {
  if (input.path !== THROTTLED_SIGN_IN_PATH) return;
  const email = emailFromBody(input.body);
  if (!email) return;
  if ((await store.count(loginFailureKey(email))) >= LOGIN_FAILURE_LIMIT) {
    throw new APIError("TOO_MANY_REQUESTS", {
      message: "Too many failed sign-in attempts. Try again in a few minutes or reset your password.",
    });
  }
}

/**
 * `hooks.after`: count a failed password check, clear the counter on success.
 * `returned` is the endpoint result Better Auth hands to after-hooks.
 */
export async function trackLoginOutcome(
  input: { path: string | undefined; body: unknown; returned: unknown },
  store: LoginFailureStore = databaseLoginFailureStore,
): Promise<void> {
  if (input.path !== THROTTLED_SIGN_IN_PATH) return;
  const email = emailFromBody(input.body);
  if (!email) return;
  const key = loginFailureKey(email);
  const failed = input.returned instanceof APIError;
  if (!failed) {
    await store.clear(key);
    return;
  }
  // Only credential failures count. Throttled, validation and server errors
  // must not extend the lock or be mistaken for a wrong password.
  const status = (input.returned as { status?: unknown }).status;
  if (status === "UNAUTHORIZED" || status === 401) {
    await store.record(key, LOGIN_FAILURE_WINDOW_MS);
  }
}
