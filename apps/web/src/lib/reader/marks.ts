/**
 * Which files the reader did not survive, so that no later action (a retry, a
 * scoring job, somebody opening the candidate) puts them through it again. The
 * attempt is written down before reading starts: even if everything went down
 * with it, it is there afterwards.
 *
 * Kept in the table of counters the app already has, for a month: after that the
 * file may be tried once more, and the row is removed (reading-status.ts).
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { db, rateLimitBuckets } from "@harly/db";

/** Reading the reader did not finish; one of them may be a restart of the app. */
export const MAX_ATTEMPTS = 2;
export const MARK_KEPT_MS = 30 * 24 * 60 * 60_000;
const keptUntil = () => new Date(Date.now() + MARK_KEPT_MS);

export type ReadingMark = {
  /** Writes the attempt down and says which one it is. */
  begin(): Promise<number>;
  /** The reader ended by itself: nothing to remember. */
  clear(): Promise<void>;
  /** The reader was stopped on this file: never again. */
  condemn(): Promise<void>;
};

export function readingMark(task: string, buffer: Buffer): ReadingMark {
  const key = `resume-read:${task}:${createHash("sha256").update(buffer).digest("hex")}`;
  return {
    async begin() {
      const resetAt = keptUntil();
      const expired = sql`${rateLimitBuckets.resetAt} <= ${new Date().toISOString()}::timestamptz`;
      const [row] = await db
        .insert(rateLimitBuckets)
        .values({ key, count: 1, resetAt })
        .onConflictDoUpdate({
          target: rateLimitBuckets.key,
          set: {
            count: sql`CASE WHEN ${expired} THEN 1 ELSE ${rateLimitBuckets.count} + 1 END`,
            resetAt: sql`CASE WHEN ${expired} THEN ${resetAt.toISOString()}::timestamptz ELSE ${rateLimitBuckets.resetAt} END`,
            updatedAt: new Date(),
          },
        })
        .returning({ count: rateLimitBuckets.count });
      return row!.count;
    },
    async clear() {
      await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
    },
    async condemn() {
      await db
        .update(rateLimitBuckets)
        .set({ count: MAX_ATTEMPTS, resetAt: keptUntil(), updatedAt: new Date() })
        .where(eq(rateLimitBuckets.key, key));
    },
  };
}
