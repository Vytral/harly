import { and, eq } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { apiKeys, db } from "@harly/db";

import { findCandidateFileForDownload } from "@/features/candidates/files-service";
import { actorCanAccess } from "@/features/workspaces/actor-access";
import { storage } from "@/lib/storage";
import { allowedResumeContentTypes } from "@/lib/storage-validation";
import { resolveStoredKey } from "@/server/api/auth";
import { readFileDownloadToken } from "@/server/api/file-download-token";
import { enforceRateLimit } from "@/server/api/ratelimit";
import { withApi } from "@/server/api/respond";

export const runtime = "nodejs";

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Target of the redirect from `.../files/{fileId}/content`. The signed link
 * stands in for the key, which is checked again here: revoking it, suspending
 * its creator or narrowing their scope also ends links already handed out.
 */
export const GET = withApi(async (request) => {
  const token = new URL(request.url).searchParams.get("token");
  const grant = token ? readFileDownloadToken(token) : null;
  if (!grant) throw ApiError.notFound("This download link is not valid.");
  await enforceRateLimit(`apikey-download:${grant.keyId}`, {
    limit: 1000,
    windowMs: 10 * 60_000,
  });

  const [key] = await db
    .select()
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.id, grant.keyId),
        eq(apiKeys.workspaceId, grant.workspaceId),
      ),
    )
    .limit(1);
  if (!key) throw ApiError.unauthorized("Invalid API key.");
  const { access } = await resolveStoredKey(key, "files:read");
  if (!(await actorCanAccess(access, "candidate", grant.candidateId))) {
    throw ApiError.notFound("File not found.");
  }

  const file = await findCandidateFileForDownload(grant);
  const bytes = await storage.read(file.key).catch(() => null);
  if (!bytes) throw ApiError.notFound("File not found.");

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": (allowedResumeContentTypes as readonly string[]).includes(
        file.fileType ?? "",
      )
        ? file.fileType!
        : "application/octet-stream",
      "Content-Disposition": contentDisposition(file.fileName),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
});
