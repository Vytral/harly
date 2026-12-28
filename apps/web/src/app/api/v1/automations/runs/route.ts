import type { RunStateFilter } from "@/features/automations/activity/types";

import { listRunsForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { listAllAutomationRunsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listAllAutomationRunsContract, async ({ query, auth }) => {
    const q = query as { limit?: number; cursor?: string; workflowId?: string; candidateId?: string; state?: RunStateFilter; from?: string; to?: string; attention?: "true" | "false" };
    const { items, meta } = await listRunsForApi(auth.access, { ...q, attention: q.attention === "true", limit: q.limit ?? 50 });
    return apiOk(items, { pagination: meta });
  }),
);
