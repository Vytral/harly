import { NextResponse } from "next/server";

import { buildOpenApiDocument } from "@/server/api/openapi/document";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { withApi } from "@/server/api/respond";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

export const runtime = "nodejs";

export const GET = withApi(async (request) => {
  await enforceRateLimit(`public:openapi:${clientIp(request)}`, {
    limit: 60,
    windowMs: 60_000,
  });

  return NextResponse.json(
    buildOpenApiDocument({
      serverUrl: getHarlyPublicOrigin(),
      version: process.env.HARLY_VERSION ?? "0.1.0-dev",
    }),
  );
}, { cors: true });
