/**
 * Whether the text of a stored resume has been tried. A file with no row here
 * was never tried (the app restarted, or too many files were waiting), so the
 * scheduled retry takes it. Kept in the table of counters the app already has,
 * for as long as the file: nothing else would let the candidate page go on
 * saying that a file could not be read.
 */
import { and, inArray, like, lte, notExists, or, sql } from "drizzle-orm";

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

/** Runs on the database or inside the transaction that removes the files. */
type Executor = Pick<typeof db, "delete">;

/**
 * Forgets what was recorded about files that are being erased. The reader's own
 * marks are by content, known here only when the file has its hash; the others
 * expire on their own.
 */
export async function forgetReadings(
  files: ReadonlyArray<{ id: string; contentHash: string | null }>,
  executor: Executor = db,
): Promise<void> {
  if (files.length === 0) return;
  const hashes = files.flatMap((file) => (file.contentHash ? [file.contentHash.toLowerCase()] : []));
  await executor.delete(rateLimitBuckets).where(
    or(
      inArray(rateLimitBuckets.key, files.map((file) => `${PREFIX}${file.id}`)),
      ...hashes.map((hash) => like(rateLimitBuckets.key, `resume-read:%:${hash.replace(/[^0-9a-f]/g, "")}`)),
    ),
  );
}

/** Nothing else removes rows from that table: expired marks, and files that are gone. */
export async function purgeReadings(now = new Date()): Promise<void> {
  await db
    .delete(rateLimitBuckets)
    .where(and(like(rateLimitBuckets.key, "resume-read:%"), lte(rateLimitBuckets.resetAt, now)));
  await db.delete(rateLimitBuckets).where(
    and(
      like(rateLimitBuckets.key, `${PREFIX}%`),
      notExists(
        db
          .select({ id: candidateFiles.id })
          .from(candidateFiles)
          .where(sql`${candidateFiles.id}::text = substr(${rateLimitBuckets.key}, ${sql.raw(String(PREFIX.length + 1))})`),
      ),
    ),
  );
}
