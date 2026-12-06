import { z } from "zod";

/** Translator scoped to `labels.storageValidation`; callers pass the one for the viewer's language. */
export type StorageValidationTranslate = (key: string, values?: Record<string, string | number | Date>) => string;

export const maxResumeFileSize = 10 * 1024 * 1024;

export const allowedResumeContentTypes = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "application/json",
] as const;

export const resumeUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(allowedResumeContentTypes),
  contentLength: z.number().int().positive().max(maxResumeFileSize),
});

export type ResumeUploadRequest = z.infer<typeof resumeUploadRequestSchema>;

export function sanitizeFilename(filename: string) {
  const sanitized = filename
    .trim()
    .replace(/[/\\]/g, "-")
    .replace(/[^a-zA-Z0-9._ -]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  return sanitized || "resume";
}

const RESUME_TYPE_BY_EXTENSION: Record<
  string,
  (typeof allowedResumeContentTypes)[number]
> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  json: "application/json",
};

/**
 * Resolves a resume File's MIME type, falling back to its filename extension
 * when the browser leaves `File.type` empty (common for `.txt` and `.json`).
 */
export function resolveResumeContentType(
  file: Pick<File, "name" | "type">,
): (typeof allowedResumeContentTypes)[number] | null {
  const normalized = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    allowedResumeContentTypes.includes(
      normalized as (typeof allowedResumeContentTypes)[number],
    )
  ) {
    return normalized as (typeof allowedResumeContentTypes)[number];
  }
  if (!normalized) {
    const ext = file.name.toLowerCase().split(".").pop() ?? "";
    return RESUME_TYPE_BY_EXTENSION[ext] ?? null;
  }
  return null;
}

export function getResumeFileValidationError(file: File, t: StorageValidationTranslate) {
  if (!resolveResumeContentType(file)) {
    return t("resumeType");
  }

  if (file.size > maxResumeFileSize) {
    return t("resumeTooLarge");
  }

  if (file.size <= 0) {
    return t("resumeRequired");
  }

  return null;
}

function workspacePrefix(workspaceId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) {
    throw new Error("Invalid workspace storage namespace.");
  }
  return `workspaces/${workspaceId}`;
}

export function isWorkspaceStorageKey(
  workspaceId: string,
  key: string,
  kind: "resumes" | "images" | "documents",
) {
  return key.startsWith(`${workspacePrefix(workspaceId)}/${kind}/`) && !key.includes("..");
}

export function createResumeStorageKey(workspaceId: string, filename: string) {
  return `${workspacePrefix(workspaceId)}/resumes/${crypto.randomUUID()}/${sanitizeFilename(filename)}`;
}

// Images (workspace logo / banner). Smaller cap than resumes.
export const maxImageFileSize = 5 * 1024 * 1024;

export const allowedImageContentTypes = [
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  "image/webp",
] as const;

export const imageUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(allowedImageContentTypes),
  contentLength: z.number().int().positive().max(maxImageFileSize),
});

export type ImageUploadRequest = z.infer<typeof imageUploadRequestSchema>;

export function getImageFileValidationError(file: File, t: StorageValidationTranslate) {
  if (
    !allowedImageContentTypes.includes(
      file.type as (typeof allowedImageContentTypes)[number],
    )
  ) {
    return t("imageType");
  }

  if (file.size > maxImageFileSize) {
    return t("imageTooLarge");
  }

  if (file.size <= 0) {
    return t("imageRequired");
  }

  return null;
}

export function createImageStorageKey(workspaceId: string, filename: string) {
  return `${workspacePrefix(workspaceId)}/images/${crypto.randomUUID()}/${sanitizeFilename(filename)}`;
}

export const maxDocumentFileSize = 25 * 1024 * 1024;

export const allowedDocumentContentTypes = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const documentUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(allowedDocumentContentTypes),
  contentLength: z.number().int().positive().max(maxDocumentFileSize),
});

export function createDocumentStorageKey(workspaceId: string, filename: string) {
  return `${workspacePrefix(workspaceId)}/documents/${crypto.randomUUID()}/${sanitizeFilename(filename)}`;
}

export function documentExtensionMatches(filename: string, contentType: string) {
  const extension = filename.toLowerCase().split(".").pop() ?? "";
  const allowed: Record<string, string[]> = {
    pdf: ["application/pdf"],
    doc: ["application/msword"],
    docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    png: ["image/png"],
    jpg: ["image/jpeg"],
    jpeg: ["image/jpeg"],
    gif: ["image/gif"],
    webp: ["image/webp"],
  };
  return (allowed[extension] ?? []).includes(contentType);
}

export function createPublicApplicationImageStorageKey(
  workspaceId: string,
  filename: string,
) {
  return `${workspacePrefix(workspaceId)}/images/public-applications/${crypto.randomUUID()}/${sanitizeFilename(filename)}`;
}
