import { NextResponse, type NextRequest } from "next/server";

import { unsubscribe } from "@/features/job-alerts/service";
import { readAlertToken } from "@/features/job-alerts/token";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

const log = createLogger("job-alerts-unsubscribe");

export const runtime = "nodejs";

/** Link scanners follow links: a GET only leads to the page with the button. */
export function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  return NextResponse.redirect(new URL(`/job-alerts/${encodeURIComponent(token)}`, getHarlyPublicOrigin()), 303);
}

/** One-click unsubscribe (RFC 8058), sent by the mail app. Safe to repeat. */
export async function POST(request: NextRequest) {
  const claim = readAlertToken(request.nextUrl.searchParams.get("token") ?? "");
  if (!claim) return new NextResponse(null, { status: 404 });
  try {
    await unsubscribe(claim.workspaceId, claim.subscriptionId);
  } catch (error) {
    log.error(error, "one-click unsubscribe could not be saved");
    return new NextResponse(null, { status: 500 });
  }
  return new NextResponse(null, { status: 200, headers: { "cache-control": "no-store" } });
}
