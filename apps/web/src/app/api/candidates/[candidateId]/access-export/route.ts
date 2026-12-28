import { NextResponse } from "next/server";

import { buildAccessExport } from "@/features/privacy/access-export/service";
import { refusedByWorkspacePolicy } from "@/features/privacy/access-export/workspace-policy";
import { extractRequestMeta } from "@/lib/audit-log";

const STATUS = {
  not_found: 404,
  merged: 409,
  deleted: 409,
  permission: 403,
  scope: 403,
  documents: 403,
  feedback: 403,
  rate_limited: 429,
  changed: 409,
  held: 409,
  invalid: 400,
} as const;

/**
 * Builds the reviewed access export and streams it to the member. Nothing is
 * stored and the response is not cacheable. Dashboard session only.
 */
export async function POST(request: Request, { params }: { params: Promise<{ candidateId: string }> }) {
  const { candidateId } = await params;
  if (await refusedByWorkspacePolicy(request, candidateId)) {
    return NextResponse.json({ reason: "policy" }, { status: 403 });
  }
  // A form on another site cannot send JSON without a preflight it would fail.
  const json = request.headers.get("content-type")?.startsWith("application/json") ?? false;
  const body: unknown = json ? await request.json().catch(() => null) : null;
  const result = await buildAccessExport(candidateId, body, extractRequestMeta(request));
  if (!result.ok) {
    return NextResponse.json(
      { reason: result.reason },
      { status: !json && result.reason === "invalid" ? 415 : STATUS[result.reason] },
    );
  }
  return new Response(result.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Harly-Parts": String(result.parts),
    },
  });
}
