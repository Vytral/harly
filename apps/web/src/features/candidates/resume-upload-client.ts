/**
 * Browser-side resume upload for forms that attach a CV right after creating a
 * candidate: get a presigned URL, upload, and hash the file. The caller checks
 * type and size first (`getResumeFileValidationError`) and records the result
 * with `attachCandidateFile`.
 */

import { resolveResumeContentType } from "@/lib/storage-validation";

export type UploadedResume = {
  fileName: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
  contentHash: string;
};

export class ResumeUploadError extends Error {
  constructor(readonly reason: "prepare" | "upload") {
    super(reason);
  }
}

type PresignResponse = { uploadUrl: string; fileUrl: string; key: string };

function isPresignResponse(value: unknown): value is PresignResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PresignResponse).uploadUrl === "string" &&
    typeof (value as PresignResponse).fileUrl === "string" &&
    typeof (value as PresignResponse).key === "string"
  );
}

async function sha256(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function uploadCandidateResume(file: File): Promise<UploadedResume> {
  const contentType = resolveResumeContentType(file) ?? file.type;
  const presign = await fetch("/api/applications/resume/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      contentType,
      contentLength: file.size,
    }),
  });
  const payload: unknown = await presign.json();
  if (!presign.ok || !isPresignResponse(payload)) throw new ResumeUploadError("prepare");

  const upload = await fetch(payload.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
  });
  if (!upload.ok) throw new ResumeUploadError("upload");

  return {
    fileName: file.name,
    fileUrl: payload.fileUrl,
    fileType: contentType,
    fileSize: file.size,
    contentHash: await sha256(file),
  };
}
