import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { candidateFiles, db } from "@harly/db";

import {
  prepareResume,
  storePreparedResume,
  type ResumeInput,
} from "@/lib/mcp/tools/candidates/resume-input";
import { McpToolError } from "@/lib/mcp/types";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { storage } from "@/lib/storage";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";

import { findCandidateFileByHash, recordCandidateFile } from "./record-file";
import { parseCandidateFileDetails } from "./resume-details";
import { getCandidateForApi } from "./service";

/**
 * Safe file metadata for the public API. Storage locations,
 * content hashes, parsed resume data, and uploader identities stay private.
 */
export type CandidateFileApi = {
  id: string;
  fileName: string;
  fileType: string | null;
  fileSize: number | null;
  createdAt: string;
};

export async function listCandidateFilesForApi(input: {
  workspaceId: string;
  candidateId: string;
}): Promise<CandidateFileApi[]> {
  // This also rejects soft-deleted candidates and prevents cross-workspace
  // probing before any file metadata is returned.
  await getCandidateForApi({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
  });

  const rows = await db
    .select({
      id: candidateFiles.id,
      fileName: candidateFiles.fileName,
      fileType: candidateFiles.fileType,
      fileSize: candidateFiles.fileSize,
      createdAt: candidateFiles.createdAt,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, input.workspaceId),
        eq(candidateFiles.candidateId, input.candidateId),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt), desc(candidateFiles.id));

  return rows.map((file) => ({
    ...file,
    createdAt: file.createdAt.toISOString(),
  }));
}

function serializeFile(file: {
  id: string;
  fileName: string;
  fileType: string | null;
  fileSize: number | null;
  createdAt: Date;
}): CandidateFileApi {
  return {
    id: file.id,
    fileName: file.fileName,
    fileType: file.fileType,
    fileSize: file.fileSize,
    createdAt: file.createdAt.toISOString(),
  };
}

/** Input the shared resume intake refuses is the caller's to fix. */
async function intake<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    if (error instanceof McpToolError) throw ApiError.unprocessable(error.message);
    throw error;
  }
}

export async function uploadCandidateFileForApi(input: {
  workspaceId: string;
  candidateId: string;
  /** The member the key acts as, recorded as the uploader. */
  actorUserId: string;
  upload: ResumeInput;
}): Promise<{ file: CandidateFileApi; created: boolean }> {
  const { workspaceId, candidateId } = input;
  const candidate = await getCandidateForApi({ workspaceId, candidateId });
  if (candidate.anonymizedAt) {
    throw ApiError.conflict("This candidate has been anonymized.");
  }

  const prepared = await intake(prepareResume(input.upload));
  const duplicate = await findCandidateFileByHash(
    db,
    workspaceId,
    candidateId,
    prepared.contentHash,
  );
  if (duplicate) return { file: serializeFile(duplicate), created: false };

  const stored = await intake(storePreparedResume(workspaceId, prepared));
  const key = resumeKeyFromUrl(stored.fileUrl)!;
  let kept = false;
  try {
    const details = await parseCandidateFileDetails({
      workspaceId,
      ...stored,
      identity: {
        firstName: candidate.firstName,
        lastName: candidate.lastName,
      },
    });
    const recorded = await recordCandidateFile({
      workspaceId,
      candidateId,
      actorId: input.actorUserId,
      file: stored,
      details,
    });
    if (!recorded) throw ApiError.notFound("Candidate not found.");
    kept = recorded.created;
    return { file: serializeFile(recorded.file), created: recorded.created };
  } finally {
    // A lost race or a failed write must not leave the object behind.
    if (!kept) await storage.delete(key).catch(() => undefined);
  }
}

/** Where a candidate's file lives. Only for code that serves the bytes itself. */
export async function findCandidateFileForDownload(input: {
  workspaceId: string;
  candidateId: string;
  fileId: string;
}) {
  await getCandidateForApi(input);
  const [file] = await db
    .select({
      fileName: candidateFiles.fileName,
      fileType: candidateFiles.fileType,
      fileUrl: candidateFiles.fileUrl,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.id, input.fileId),
        eq(candidateFiles.workspaceId, input.workspaceId),
        eq(candidateFiles.candidateId, input.candidateId),
      ),
    )
    .limit(1);
  const key = file ? resumeKeyFromUrl(file.fileUrl) : null;
  // `resumes/` without a workspace is the layout of early installations.
  if (
    !file ||
    !key ||
    !(key.startsWith("resumes/") || isWorkspaceStorageKey(input.workspaceId, key, "resumes"))
  ) {
    throw ApiError.notFound("File not found.");
  }
  return { key, fileName: file.fileName, fileType: file.fileType };
}
