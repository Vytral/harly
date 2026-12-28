import "server-only";

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";

import { candidateFiles, candidates, db, importItems, type ImportItem } from "@harly/db";

import { recordReading } from "@/lib/resume/reading-status";
import { verifyResumeUpload } from "@/features/applications/resume-upload";
import { findCandidateFileByHash } from "@/features/candidates/record-file";
import { storage } from "@/lib/storage";
import { createResumeStorageKey } from "@/lib/storage-validation";

import { downloadResume, FileRefused } from "./download";
import { lockRun } from "./lease";
import { ProviderError, type ProviderHttp } from "./sources/http";
import type { Credentials, SourceAdapter } from "./sources/types";

type FileState = { state: "done" | "none" | "failed"; fileId?: string; code?: string };

async function record(runId: string, worker: string, item: ImportItem, file: FileState) {
  await db.transaction(async (tx) => {
    await lockRun(tx, runId, worker, "files");
    await tx
      .update(importItems)
      .set({ decision: { ...item.decision, file: file.state, ...(file.fileId ? { fileId: file.fileId } : {}), ...(file.code ? { fileCode: file.code } : {}) } })
      .where(eq(importItems.id, item.id));
  });
}

/** Stores one person's resume. Nothing is parsed, scored or sent to a model. */
export async function importResume(input: {
  runId: string;
  worker: string;
  workspaceId: string;
  item: ImportItem;
  adapter: SourceAdapter;
  credentials: Credentials;
  http: ProviderHttp;
}): Promise<void> {
  const { runId, worker, workspaceId, item, adapter } = input;
  try {
    const ref = await adapter.resume!(input.credentials, item.externalId, input.http);
    if (!ref) return await record(runId, worker, item, { state: "none" });
    const bytes = await downloadResume(ref);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const key = createResumeStorageKey(workspaceId, ref.fileName);
    await storage.put(key, bytes, "application/octet-stream");
    let kept = false;
    let createdId: string | null = null;
    try {
      const verified = await verifyResumeUpload({ workspaceId, key, fileName: ref.fileName });
      if (!verified) throw new FileRefused("file_unsupported");
      await storage.put(key, bytes, verified.fileType);
      await db.transaction(async (tx) => {
        await lockRun(tx, runId, worker, "files");
        const [person] = await tx
          .select({ id: candidates.id, deletedAt: candidates.deletedAt, anonymizedAt: candidates.anonymizedAt })
          .from(candidates)
          .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, item.recordId!)))
          .for("no key update");
        let file: FileState = { state: "none" };
        if (person && !person.deletedAt && !person.anonymizedAt) {
          if (!(await findCandidateFileByHash(tx, workspaceId, person.id, hash))) {
            const [created] = await tx
              .insert(candidateFiles)
              .values({
                workspaceId,
                candidateId: person.id,
                fileName: verified.fileName,
                fileUrl: verified.fileUrl,
                fileType: verified.fileType,
                fileSize: verified.fileSize,
                contentHash: hash,
              })
              .returning({ id: candidateFiles.id });
            file = { state: "done", fileId: created!.id };
            createdId = created!.id;
            kept = true;
          }
        }
        await tx
          .update(importItems)
          .set({ decision: { ...item.decision, file: file.state, ...(file.fileId ? { fileId: file.fileId } : {}) } })
          .where(eq(importItems.id, item.id));
      });
      // Recorded as taken care of, so that the scheduled reading leaves it: an
      // import parses nothing and sends nothing to a model.
      if (createdId) await recordReading(createdId, undefined);
    } catch (error) {
      if (!createdId) kept = false;
      throw error;
    } finally {
      if (!kept) await storage.delete(key).catch(() => {});
    }
  } catch (error) {
    if (error instanceof FileRefused) return record(runId, worker, item, { state: "failed", code: error.code });
    if (error instanceof ProviderError && (error.kind === "gone" || error.kind === "fatal")) {
      return record(runId, worker, item, { state: "failed", code: "file_unavailable" });
    }
    throw error;
  }
}
