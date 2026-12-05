import { readFile } from "node:fs/promises";
import path from "node:path";

import { getLocalUploadPath } from "@harly/storage";
import { NextResponse } from "next/server";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";
import { isPrivateResumeStorageKey, isPublicUploadStorageKey } from "@/lib/upload-access";
import {
  EXTENSION_CONTENT_TYPES,
  isImageContentType,
  sniffImageType,
} from "@/lib/upload-content";
import { findCandidateFileForKey } from "@/lib/resume/find-candidate-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const dynamicParams = true;


export async function GET(
  _request: Request,
  { params }: { params: Promise<{ key: string[] }> },
) {
  if (process.env.STORAGE_PROVIDER === "s3") {
    return new NextResponse("Not found", { status: 404 });
  }

  const { key } = await params;
  const storageKey = key.join("/");
  if (!storageKey || storageKey.includes("..")) {
    return new NextResponse("Not found", { status: 404 });
  }

  // Resumes are private candidate data. They used to be served as public,
  // one-year immutable assets, which meant a leaked/guessed URL was enough to
  // read a CV and a browser/CDN could keep it after deletion.
  const isResume = isPrivateResumeStorageKey(storageKey);
  // Only images/logos are public. Signed PDFs, offer letters, signatures and
  // documents are served by permission-checked routes, never by URL alone.
  if (!isResume && !isPublicUploadStorageKey(storageKey)) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (isResume) {
    const context = await getWorkspaceContextOrNull();
    if (!context) return new NextResponse("Not found", { status: 404 });

    // Keep legacy URLs compatible, but resolve every private key to a database
    // file before reading it. Legacy keys have no workspace segment, so the
    // workspace-scoped candidateFiles lookup is the tenant boundary.
    const candidateFile = await findCandidateFileForKey(
      context.organization.id,
      storageKey,
    );
    if (!candidateFile) return new NextResponse("Not found", { status: 404 });

    try {
      await requireCandidatePermission(
        "candidates:view",
        candidateFile.candidateId,
      );
    } catch {
      return new NextResponse("Not found", { status: 404 });
    }

    const workspaceMatch = storageKey.match(/^workspaces\/([^/]+)\//);
    if (workspaceMatch && workspaceMatch[1] !== context.organization.id) {
      return new NextResponse("Not found", { status: 404 });
    }
  }

  try {
    const file = await readFile(getLocalUploadPath(storageKey));
    const contentType =
      EXTENSION_CONTENT_TYPES[path.extname(storageKey).toLowerCase()] ??
      "application/octet-stream";

    // Public uploads (anonymous presign) must be a real image whose bytes
    // match the type implied by the extension; anything else is not served.
    if (!isResume) {
      const sniffed = sniffImageType(file);
      if (!sniffed || sniffed !== contentType) {
        return new NextResponse("Not found", { status: 404 });
      }
    }

    return new NextResponse(new Uint8Array(file), {
      headers: {
        "Cache-Control": isResume ? "private, no-store" : "public, max-age=31536000, immutable",
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        // Anything that is not an image (resumes: PDF, unknown types) is a
        // download, never rendered in the app's origin.
        ...(isImageContentType(contentType)
          ? {}
          : { "Content-Disposition": "attachment" }),
        ...(path.extname(storageKey).toLowerCase() === ".svg"
          ? {
              "Content-Security-Policy":
                "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            }
          : {}),
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
