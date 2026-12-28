/**
 * Which files the reader did not survive, so that no later action (a retry, a
 * scoring job, somebody opening the candidate) puts them through it again. The
 * attempt is written down before reading starts: even if everything went down
 * with it, it is there afterwards.
 *
 * Kept in the table of counters the app already has, with a date far ahead.
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { db, rateLimitBuckets } from "@harly/db";

/** Reading the reader did not finish; one of them may be a restart of the app. */
const MAX_ATTEMPTS = 2;
const KEPT_UNTIL = new Date("2999-01-01T00:00:00Z");

export type ReadingMark = {
  /** Writes the attempt down. False when the file has had its attempts. */
  begin(): Promise<boolean>;
  /** The reader ended by itself: nothing to remember. */
  clear(): Promise<void>;
  /** The reader was stopped on this file: never again. */
  condemn(): Promise<void>;
};

export function readingMark(task: string, buffer: Buffer): ReadingMark {
  const key = `resume-read:${task}:${createHash("sha256").update(buffer).digest("hex")}`;
  return {
    async begin() {
      const [row] = await db
        .insert(rateLimitBuckets)
        .values({ key, count: 1, resetAt: KEPT_UNTIL })
        .onConflictDoUpdate({
          target: rateLimitBuckets.key,
          set: { count: sql`${rateLimitBuckets.count} + 1`, updatedAt: new Date() },
        })
        .returning({ count: rateLimitBuckets.count });
      return row!.count <= MAX_ATTEMPTS;
    },
    async clear() {
      await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
    },
    async condemn() {
      await db
        .update(rateLimitBuckets)
        .set({ count: MAX_ATTEMPTS, updatedAt: new Date() })
        .where(eq(rateLimitBuckets.key, key));
    },
  };
}
