import "server-only";

import { and, desc, eq, gt, gte, isNull, lt, notExists } from "drizzle-orm";

import { candidateFiles, candidates, db, rateLimitBuckets, sampleDataItems } from "@harly/db";

import { parseStoredResume } from "@/features/applications/auto-resume-parse";
import { createLogger } from "@/lib/logger";
import { readerBusy } from "@/lib/reader/run";
import { MAX_FILE_ATTEMPTS, purgeReadings, triedKeyOfFile } from "@/lib/resume/reading-status";

const log = createLogger("resume-parse-retry");

/** Older files are left as they are. */
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Younger ones may still be being read by the request that stored them. */
const MIN_AGE_MS = 10 * 60_000;
const PER_RUN = 5;
/** No file is started after this long; the scheduler waits 120 s. */
const BUDGET_MS = 45_000;

/** Reads resumes that were stored and not yet read, newest first, twice at most. */
export async function retryUnreadResumes(now = Date.now()): Promise<number> {
  await purgeReadings(new Date(now));
  const files = await db
    .select({
      id: candidateFiles.id,
      workspaceId: candidateFiles.workspaceId,
      fileName: candidateFiles.fileName,
      fileUrl: candidateFiles.fileUrl,
      fileType: candidateFiles.fileType,
      fileSize: candidateFiles.fileSize,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
    })
    .from(candidateFiles)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, candidateFiles.candidateId),
        eq(candidates.workspaceId, candidateFiles.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .where(
      and(
        isNull(candidateFiles.parsedAt),
        gt(candidateFiles.createdAt, new Date(now - MAX_AGE_MS)),
        lt(candidateFiles.createdAt, new Date(now - MIN_AGE_MS)),
        notExists(
          db
            .select({ key: rateLimitBuckets.key })
            .from(rateLimitBuckets)
            .where(
              and(
                eq(rateLimitBuckets.key, triedKeyOfFile),
                gte(rateLimitBuckets.count, MAX_FILE_ATTEMPTS),
                gt(rateLimitBuckets.resetAt, new Date(now)),
              ),
            ),
        ),
        // Sample data is not anybody's application, and reading it may cost money.
        notExists(
          db
            .select({ id: sampleDataItems.id })
            .from(sampleDataItems)
            .where(
              and(
                eq(sampleDataItems.workspaceId, candidates.workspaceId),
                eq(sampleDataItems.entityType, "candidate"),
                eq(sampleDataItems.entityId, candidates.id),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(PER_RUN);

  const started = Date.now();
  let taken = 0;
  for (const file of files) {
    // Uploads arriving now go first.
    if (readerBusy() || Date.now() - started > BUDGET_MS) break;
    taken += 1;
    try {
      await parseStoredResume(file, { firstName: file.firstName, lastName: file.lastName });
    } catch (error) {
      log.error({ err: error, fileId: file.id }, "could not read a stored resume");
    }
  }
  return taken;
}
