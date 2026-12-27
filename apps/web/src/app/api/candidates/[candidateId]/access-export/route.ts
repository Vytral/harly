import { NextResponse } from "next/server";

import { buildAccessExport } from "@/features/privacy/access-export/service";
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
  // A form on another site cannot send JSON without a preflight it would fail.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return NextResponse.json({ reason: "invalid" }, { status: 415 });
  }
  const { candidateId } = await params;
  const body: unknown = await request.json().catch(() => null);
  const result = await buildAccessExport(candidateId, body, extractRequestMeta(request));
  if (!result.ok) {
    return NextResponse.json({ reason: result.reason }, { status: STATUS[result.reason] });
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
