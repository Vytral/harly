import { eq } from "drizzle-orm";

import { db, organization as organizationTable } from "@harly/db";
import { safeFetchImage } from "@/lib/ssrf";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";

import type { ImageFormat } from "./image-processing-types";
import { convertEmailLogo as convertLogoForEmail } from "./image-processor-node";

export type { ConvertLogoOptions, ImageFormat } from "./image-processing-types";
export { convertEmailLogo as convertLogoForEmail } from "./image-processor-node";

const MAX_LOGO_DOWNLOAD_BYTES = 5 * 1024 * 1024;
/** Local-storage logo keys a workspace may convert: its own images or logos only. */
export function isOwnLogoStorageKey(organizationId: string, key: string): boolean {
  if (key.includes("..") || key.includes("\\")) return false;
  return (
    isWorkspaceStorageKey(organizationId, key, "images") ||
    key.startsWith(`logos/${organizationId}/`)
  );
}

const EXTENSION_MIME_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function guessMimeTypeFromExtension(url: string): string {
  const extension = url.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME_TYPES[extension] ?? "image/png";
}

async function readLogoBody(response: Response): Promise<Buffer> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_LOGO_DOWNLOAD_BYTES) {
    throw new Error("Logo is too large.");
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_LOGO_DOWNLOAD_BYTES) {
      await reader.cancel();
      throw new Error("Logo is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch a logo URL (SSRF-safe), convert it to an email-friendly format, upload
 * it, and persist the resulting URL on the organization row. The organization
 * is resolved server-side from the session , callers must NOT pass a
 * client-supplied workspace id, which would let one org overwrite another's
 * email logo.
 */
export async function convertAndStoreLogo(input: {
  organizationId: string;
  logoUrl: string;
  storage: {
    getPresignedUploadUrl(params: {
      key: string;
      contentType: string;
      contentLength: number;
    }): Promise<{ uploadUrl: string; fileUrl: string }>;
    read(key: string): Promise<Buffer>;
    put(key: string, content: Buffer, contentType: string): Promise<void>;
  };
}): Promise<{ success: boolean; logoEmailUrl?: string; format?: string }> {
  const { organizationId, logoUrl, storage } = input;

  // Local-storage uploads produce a relative /uploads/... path, not a
  // fetchable URL — safeFetchImage would reject it (not absolute) or, once
  // resolved against our own origin, reject it again as a loopback/internal
  // host. Read those bytes straight from the storage adapter instead.
  let buffer: Buffer;
  let contentType: string;
  if (logoUrl.startsWith("/uploads/")) {
    const key = logoUrl.slice("/uploads/".length);
    if (!isOwnLogoStorageKey(organizationId, key)) {
      throw new Error("Logo must be one of this workspace's uploaded images.");
    }
    buffer = await storage.read(key);
    contentType = guessMimeTypeFromExtension(logoUrl);
  } else {
    const response = await safeFetchImage(logoUrl);
    if (!response.ok) {
      throw new Error("Failed to fetch logo.");
    }
    contentType = response.headers.get("content-type") || "image/png";
    buffer = await readLogoBody(response);
  }

  if (!needsEmailConversion(contentType)) {
    const format = getRecommendedEmailFormat(contentType);
    const converted = await convertLogoForEmail(buffer, contentType, {
      format,
      width: 400,
      height: 120,
      quality: 90,
    });

    const emailKey = `logos/${organizationId}/email.${converted.extension}`;
    // getPresignedUploadUrl is only consulted for its fileUrl shape here — the
    // actual write goes through the trusted server-side storage.put(), not the
    // intent-gated /api/storage/upload endpoint (that's scoped to browser
    // uploads under workspaces/{id}/{resumes,images,documents}/... and would
    // reject a logos/... key outright).
    const uploadResult = await storage.getPresignedUploadUrl({
      key: emailKey,
      contentType: converted.mimeType,
      contentLength: converted.buffer.length,
    });
    await storage.put(emailKey, converted.buffer, converted.mimeType);

    await db
      .update(organizationTable)
      .set({ logoEmail: uploadResult.fileUrl })
      .where(eq(organizationTable.id, organizationId));

    return {
      success: true,
      logoEmailUrl: uploadResult.fileUrl,
      format: converted.extension,
    };
  }

  const converted = await convertLogoForEmail(buffer, contentType, {
    format: "png",
    width: 400,
    height: 120,
  });

  const emailKey = `logos/${organizationId}/email.png`;
  const uploadResult = await storage.getPresignedUploadUrl({
    key: emailKey,
    contentType: "image/png",
    contentLength: converted.buffer.length,
  });
  await storage.put(emailKey, converted.buffer, "image/png");

  await db
    .update(organizationTable)
    .set({ logoEmail: uploadResult.fileUrl })
    .where(eq(organizationTable.id, organizationId));

  return { success: true, logoEmailUrl: uploadResult.fileUrl, format: "png" };
}

/**
 * Get the recommended email format for a given MIME type.
 */
/**
 * Check if a MIME type needs conversion for email compatibility.
 * SVG images must be converted; raster formats are generally fine.
 */
export function needsEmailConversion(mimeType: string): boolean {
  return mimeType === "image/svg+xml";
}

/**
 * Get the recommended email format for a given MIME type.
 */
export function getRecommendedEmailFormat(
  mimeType: string,
): ImageFormat {
  if (mimeType === "image/svg+xml") return "png";
  if (mimeType === "image/jpeg") return "jpeg";
  if (mimeType === "image/webp") return "webp";
  return "png"; // Default to PNG for unknown formats
}
