import { NextResponse } from "next/server";

import { loadReviewCard } from "@/features/review-session/card";
import { isUuid } from "@/features/review-session/shared";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "private, no-store" };

/** One person's card. Not found and not allowed look the same. */
export async function GET(request: Request) {
  const applicationId = new URL(request.url).searchParams.get("application");
  if (!(await getWorkspaceContextOrNull()) || !isUuid(applicationId)) {
    return new NextResponse(null, { status: 404, headers: HEADERS });
  }
  const card = await loadReviewCard(await resolveSearchActor(), applicationId);
  return card
    ? NextResponse.json({ card }, { headers: HEADERS })
    : new NextResponse(null, { status: 404, headers: HEADERS });
}
