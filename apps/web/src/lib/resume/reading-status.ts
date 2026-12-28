/**
 * Whether the text of a stored resume has been tried. A file with no row here
 * was never tried (the app restarted, or too many files were waiting), so the
 * scheduled retry takes it. Kept in the table of counters the app already has,
 * with a date far ahead.
 */
import { sql } from "drizzle-orm";

import { candidateFiles, db, rateLimitBuckets } from "@harly/db";

import { createLogger } from "@/lib/logger";

const log = createLogger("resume-reading");

const TRIED = 1;
/** Refused for good: the candidate page says it could not be read. */
export const UNREADABLE = 2;

/** `later`: try again another time. `refused`: this file will not be read. */
export type Unread = "later" | "refused";

const PREFIX = "resume-tried:";
/** The key of the file in the current row of `candidate_files`, for joins. */
export const readingKeyOfFile = sql`${PREFIX} || ${candidateFiles.id}::text`;

export async function recordReading(fileId: string, unread: Unread | undefined): Promise<void> {
  if (unread === "later") return;
  const count = unread === "refused" ? UNREADABLE : TRIED;
  try {
    await db
      .insert(rateLimitBuckets)
      .values({ key: `${PREFIX}${fileId}`, count, resetAt: new Date("2999-01-01T00:00:00Z") })
      .onConflictDoUpdate({ target: rateLimitBuckets.key, set: { count, updatedAt: new Date() } });
  } catch (error) {
    log.error({ err: error, fileId }, "could not record a resume reading");
  }
}
