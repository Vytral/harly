import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { activityEvents, candidateFiles, candidates, db } from "@harly/db";

import {
  hasParsedResumeDetails,
  type ParsedResumeDetails,
} from "@/features/candidates/resume-details";
import { createLogger } from "@/lib/logger";
import { recordReading, type Unread } from "@/lib/resume/reading-status";

const log = createLogger("candidate-files");

/**
 * The write behind a candidate file upload, shared by the dashboard action (and
 * through it MCP) and the REST API. Callers authorize and verify the stored
 * object first.
 */

export const candidateFileColumns = {
  id: candidateFiles.id,
  fileName: candidateFiles.fileName,
  fileUrl: candidateFiles.fileUrl,
  fileType: candidateFiles.fileType,
  fileSize: candidateFiles.fileSize,
  contentHash: candidateFiles.contentHash,
  parsedSummary: candidateFiles.parsedSummary,
  parsedSkills: candidateFiles.parsedSkills,
  parsedEducation: candidateFiles.parsedEducation,
  parsedExperienceYears: candidateFiles.parsedExperienceYears,
  parsedAt: candidateFiles.parsedAt,
  createdAt: candidateFiles.createdAt,
};

/** Newest file of this candidate with the same content hash, if any. */
export async function findCandidateFileByHash(
  executor: Pick<typeof db, "select">,
  workspaceId: string,
  candidateId: string,
  contentHash: string,
) {
  const [existing] = await executor
    .select(candidateFileColumns)
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, workspaceId),
        eq(candidateFiles.candidateId, candidateId),
        eq(candidateFiles.contentHash, contentHash.toLowerCase()),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(1);
  return existing ?? null;
}

/**
 * Insert the file row and its activity entry, or return the file the candidate
 * already has. Null when the candidate is not in the workspace. The candidate
 * row is locked so two uploads of one file cannot both insert.
 */
export async function recordCandidateFile(input: {
  workspaceId: string;
  candidateId: string;
  actorId: string;
  file: {
    fileName: string;
    fileUrl: string;
    fileType: string;
    fileSize: number;
    contentHash?: string | null;
  };
  details: ParsedResumeDetails & { unread?: Unread };
}) {
  const { workspaceId, candidateId, file, details } = input;
  const recorded = await db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!candidate) return null;

    if (file.contentHash) {
      const existing = await findCandidateFileByHash(
        tx,
        workspaceId,
        candidateId,
        file.contentHash,
      );
      if (existing) return { created: false, file: existing };
    }

    const [created] = await tx
      .insert(candidateFiles)
      .values({
        workspaceId,
        candidateId,
        fileName: file.fileName,
        fileUrl: file.fileUrl,
        fileType: file.fileType,
        fileSize: file.fileSize,
        contentHash: file.contentHash?.toLowerCase() ?? null,
        parsedSummary: details.summary,
        parsedSkills: details.skills,
        parsedEducation: details.education,
        parsedExperienceYears: details.experienceYears,
        parsedExperience: details.experience,
        parsedEducationItems: details.educationItems,
        parsedAt: hasParsedResumeDetails(details) ? new Date() : null,
        uploadedById: input.actorId,
      })
      .returning(candidateFileColumns);
    if (!created) throw new Error("File could not be saved.");

    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: input.actorId,
      entityType: "candidate",
      entityId: candidateId,
      type: "file.uploaded",
      metadata: { fileName: file.fileName, fileUrl: file.fileUrl },
    });

    return { created: true, file: created };
  });
  // Not read now: no count, and the scheduled job takes it.
  if (recorded?.created && details.unread !== "busy") {
    await recordReading(recorded.file.id, details.unread).catch((error) =>
      log.error({ err: error }, "could not record a resume reading"),
    );
  }
  return recorded;
}
