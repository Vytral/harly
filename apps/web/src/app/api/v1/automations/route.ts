import { parseLimit } from "@harly/api";

import { listAutomationsForApi } from "@/features/automations/api";
import { AUTOMATIONS_API_GONE_MESSAGE } from "@/features/automations/status";
import { buildRouteHandler } from "@/server/api/contracts";
import { listAutomationsContract } from "@/server/api/contracts/automations";
import { apiError, apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listAutomationsContract, async ({ query, auth }) => {
    const q = query as { limit?: number; cursor?: string };
    const { items, meta } = await listAutomationsForApi(auth.access, {
      cursor: q.cursor,
      limit: q.limit ?? Math.min(parseLimit(null), 50),
    });
    return apiOk(items, { pagination: meta });
  }),
);

/** Creating an automation stays out of the public API; import makes a draft. */
export const POST = withApi(async () => apiError("gone", AUTOMATIONS_API_GONE_MESSAGE));
