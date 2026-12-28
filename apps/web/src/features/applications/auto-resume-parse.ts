import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { candidateFiles, candidates, db } from "@harly/db";

import {
  hasParsedResumeDetails,
  parseCandidateFileDetails,
} from "@/features/candidates/resume-details";
import { createLogger } from "@/lib/logger";
import { claimReading, MAX_FILE_ATTEMPTS, recordReading } from "@/lib/resume/reading-status";

const log = createLogger("application-resume-parse");

/**
 * Parse the resumes stored with a public application (career page or public
 * REST intake) the same way a dashboard upload is parsed: the AI structured
 * parse when the workspace has AI configured, the heuristic parse otherwise.
 * Runs after the response is sent; failures are logged and never surface to
 * the candidate.
 */
export async function scheduleApplicationResumeParse(
  candidateId: string,
  workspaceId: string,
): Promise<void> {
  try {
    const [candidate] = await db
      .select({ firstName: candidates.firstName, lastName: candidates.lastName })
      .from(candidates)
      .where(
        and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)),
      )
      .limit(1);
    if (!candidate) return;

    const files = await db
      .select({
        id: candidateFiles.id,
        fileName: candidateFiles.fileName,
        fileUrl: candidateFiles.fileUrl,
        fileType: candidateFiles.fileType,
        fileSize: candidateFiles.fileSize,
      })
      .from(candidateFiles)
      .where(
        and(
          eq(candidateFiles.workspaceId, workspaceId),
          eq(candidateFiles.candidateId, candidateId),
          isNull(candidateFiles.parsedAt),
          isNull(candidateFiles.uploadedById),
        ),
      );

    for (const file of files) {
      try {
        await parseStoredResume({ ...file, workspaceId }, candidate);
      } catch (error) {
        log.error({ err: error, candidateId, workspaceId, fileId: file.id }, "application resume parse failed");
      }
    }
  } catch (error) {
    log.error(
      { err: error, candidateId, workspaceId },
      "application resume parse failed; application was saved",
    );
  }
}

/** Reads one stored resume and saves what it says. */
export async function parseStoredResume(
  file: {
    id: string;
    workspaceId: string;
    fileName: string;
    fileUrl: string;
    fileType: string | null;
    fileSize: number | null;
  },
  identity: { firstName: string | null; lastName: string | null },
): Promise<void> {
  // Counted first: whatever fails below, this file is not taken for ever.
  const attempt = await claimReading(file.id);
  if (attempt > MAX_FILE_ATTEMPTS) return;

  const details = await parseCandidateFileDetails({
    workspaceId: file.workspaceId,
    fileUrl: file.fileUrl,
    fileName: file.fileName,
    fileType: file.fileType ?? "",
    fileSize: file.fileSize ?? 0,
    identity: { firstName: identity.firstName, lastName: identity.lastName },
    // The AI provider is paid for: one attempt at most asks it.
    useAi: attempt === 1,
  });
  if (hasParsedResumeDetails(details)) {
    await db
      .update(candidateFiles)
      .set({
        parsedSummary: details.summary,
        parsedSkills: details.skills,
        parsedEducation: details.education,
        parsedExperienceYears: details.experienceYears,
        parsedExperience: details.experience,
        parsedEducationItems: details.educationItems,
        parsedAt: new Date(),
      })
      .where(
        and(
          eq(candidateFiles.id, file.id),
          eq(candidateFiles.workspaceId, file.workspaceId),
          isNull(candidateFiles.parsedAt),
        ),
      );
  }
  await recordReading(file.id, details.unread);
}
