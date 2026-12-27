import { NextResponse } from "next/server";

import { resultsFile } from "@/features/imports/results-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const file = await resultsFile((await params).runId);
  if (!file) return new NextResponse(null, { status: 404 });
  return new NextResponse(file, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="harly-import-results.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
