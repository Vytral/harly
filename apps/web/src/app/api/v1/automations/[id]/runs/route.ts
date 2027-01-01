import type { RunStateFilter } from "@/features/automations/activity/types";

import { listRunsForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { listAutomationRunsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listAutomationRunsContract, async ({ params, query, auth }) => {
    const q = query as { limit?: number; cursor?: string; workflowId?: string; candidateId?: string; state?: RunStateFilter; from?: string; to?: string; attention?: "true" | "false" };
    const { items, meta } = await listRunsForApi(auth.access, { ...q, workflowId: params.id, attention: q.attention === "true", limit: q.limit ?? 50 });
    return apiOk(items, { pagination: meta });
  }),
);
