/**
 * How many times the text of a stored resume has been taken on, and whether it
 * was refused for good. Kept in the table of counters the app already has.
 *
 * The attempt is counted before anything is done, so that whatever fails after
 * (storage, the database, the AI provider, a crash) a file is taken at most
 * twice. A file with no count was never tried (the app restarted, or too many
 * files were waiting) and the scheduled retry takes it.
 */
import { and, eq, inArray, like, lte, notExists, or, sql } from "drizzle-orm";

import { candidateFiles, db, rateLimitBuckets } from "@harly/db";

export const MAX_FILE_ATTEMPTS = 2;
/** Longer than the age of the files the retry looks at. */
const COUNT_KEPT_MS = 14 * 24 * 60 * 60_000;
/** The candidate page says so for as long as the file exists. */
const WITH_THE_FILE = new Date("2999-01-01T00:00:00Z");
export const UNREADABLE = 2;

/**
 * `busy`: nothing was done. `later`: tried without result, may be tried again.
 * `refused`: this file will not be read.
 */
export type Unread = "busy" | "later" | "refused";

const TRIED = "resume-tried:";
const REFUSED = "resume-unreadable:";

/** The keys of the file in the current row of `candidate_files`, for joins. */
export const triedKeyOfFile = sql`${TRIED} || ${candidateFiles.id}::text`;
export const unreadableKeyOfFile = sql`${REFUSED} || ${candidateFiles.id}::text`;

/** Counts an attempt and says which one it is. Throws if it cannot be written. */
export async function claimReading(fileId: string, now = new Date()): Promise<number> {
  const resetAt = new Date(now.getTime() + COUNT_KEPT_MS);
  const expired = sql`${rateLimitBuckets.resetAt} <= ${now.toISOString()}::timestamptz`;
  const [row] = await db
    .insert(rateLimitBuckets)
    .values({ key: `${TRIED}${fileId}`, count: 1, resetAt })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: sql`CASE WHEN ${expired} THEN 1 ELSE ${rateLimitBuckets.count} + 1 END`,
        resetAt: sql`CASE WHEN ${expired} THEN ${resetAt.toISOString()}::timestamptz ELSE ${rateLimitBuckets.resetAt} END`,
        updatedAt: now,
      },
    })
    .returning({ count: rateLimitBuckets.count });
  return row!.count;
}

async function put(key: string, count: number, resetAt: Date) {
  await db
    .insert(rateLimitBuckets)
    .values({ key, count, resetAt })
    .onConflictDoUpdate({ target: rateLimitBuckets.key, set: { count, resetAt, updatedAt: new Date() } });
}

/** What came of an attempt that was carried through. */
export async function recordReading(fileId: string, unread: Unread | undefined): Promise<void> {
  if (unread === "busy") {
    // Nothing was done: the attempt is given back.
    await db
      .update(rateLimitBuckets)
      .set({ count: sql`greatest(${rateLimitBuckets.count} - 1, 0)`, updatedAt: new Date() })
      .where(eq(rateLimitBuckets.key, `${TRIED}${fileId}`));
    return;
  }
  if (unread === "later") return;
  await put(`${TRIED}${fileId}`, MAX_FILE_ATTEMPTS, new Date(Date.now() + COUNT_KEPT_MS));
  if (unread === "refused") await put(`${REFUSED}${fileId}`, UNREADABLE, WITH_THE_FILE);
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
      inArray(rateLimitBuckets.key, files.flatMap((file) => [`${TRIED}${file.id}`, `${REFUSED}${file.id}`])),
      ...hashes.map((hash) => like(rateLimitBuckets.key, `resume-read:%:${hash.replace(/[^0-9a-f]/g, "")}`)),
    ),
  );
}

/** Nothing else removes rows from that table: expired ones, and files that are gone. */
export async function purgeReadings(now = new Date()): Promise<void> {
  await db
    .delete(rateLimitBuckets)
    .where(
      and(
        or(like(rateLimitBuckets.key, "resume-read:%"), like(rateLimitBuckets.key, `${TRIED}%`)),
        lte(rateLimitBuckets.resetAt, now),
      ),
    );
  for (const prefix of [TRIED, REFUSED]) {
    await db.delete(rateLimitBuckets).where(
      and(
        like(rateLimitBuckets.key, `${prefix}%`),
        notExists(
          db
            .select({ id: candidateFiles.id })
            .from(candidateFiles)
            .where(sql`${candidateFiles.id}::text = substr(${rateLimitBuckets.key}, ${sql.raw(String(prefix.length + 1))})`),
        ),
      ),
    );
  }
}
