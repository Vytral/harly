import "server-only";

import { randomUUID } from "node:crypto";

import { and, desc, eq, isNull, or } from "drizzle-orm";

import { candidateFiles, candidates, db, workspaceSettings } from "@harly/db";

import { createLogger } from "@/lib/logger";
import { extractResumePhoto } from "@/lib/resume/extract-photo";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { storage } from "@/lib/storage";
import {
  createImageStorageKey,
  isWorkspaceStorageKey,
  maxResumeFileSize,
} from "@/lib/storage-validation";

const log = createLogger("application-resume-photo");

/**
 * Use the portrait inside a candidate's resume (PDF or DOCX) as their avatar
 * when they have none and the workspace allows it. The image is read from the
 * stored resume on the server, re-encoded and stored like any uploaded photo;
 * nothing is sent to a third party. Runs after the response is sent; failures
 * are logged and never surface to the candidate.
 */
export async function scheduleApplicationResumePhoto(
  candidateId: string,
  workspaceId: string,
): Promise<void> {
  let storedKey: string | null = null;
  try {
    const [candidate] = await db
      .select({ avatarUrl: candidates.avatarUrl })
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)))
      .limit(1);
    if (!candidate || candidate.avatarUrl) return;

    const [settings] = await db
      .select({ useResumePhoto: workspaceSettings.useResumePhoto })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1);
    // No settings row means the default, which is on.
    if (settings && !settings.useResumePhoto) return;

    const [file] = await db
      .select({
        fileUrl: candidateFiles.fileUrl,
        fileType: candidateFiles.fileType,
        fileSize: candidateFiles.fileSize,
      })
      .from(candidateFiles)
      .where(
        and(
          eq(candidateFiles.workspaceId, workspaceId),
          eq(candidateFiles.candidateId, candidateId),
        ),
      )
      .orderBy(desc(candidateFiles.createdAt))
      .limit(1);
    if (!file) return;

    const key = resumeKeyFromUrl(file.fileUrl);
    if (
      !key ||
      !isWorkspaceStorageKey(workspaceId, key, "resumes") ||
      (file.fileSize ?? 0) > maxResumeFileSize
    ) {
      return;
    }

    const buffer = await storage.read(key);
    if (buffer.byteLength === 0 || buffer.byteLength > maxResumeFileSize) return;

    const photo = await extractResumePhoto({ buffer, mimeType: file.fileType });
    if (!photo) return;

    storedKey = createImageStorageKey(workspaceId, `${randomUUID()}.${photo.extension}`);
    await storage.put(storedKey, photo.buffer, photo.contentType);

    // Only fill an empty avatar: a recruiter or the candidate may have set one
    // while the resume was being read.
    const updated = await db
      .update(candidates)
      .set({
        avatarUrl: `/api/storage/image?key=${encodeURIComponent(storedKey)}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
          or(isNull(candidates.avatarUrl), eq(candidates.avatarUrl, "")),
        ),
      )
      .returning({ id: candidates.id });

    if (updated.length === 0) {
      await storage.delete(storedKey).catch(() => undefined);
    }
  } catch (error) {
    if (storedKey) await storage.delete(storedKey).catch(() => undefined);
    log.error(
      { err: error, candidateId, workspaceId },
      "resume photo extraction failed; application was saved",
    );
  }
}
