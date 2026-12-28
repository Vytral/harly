import { bulkRetryForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { bulkRetryAutomationRunsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(bulkRetryAutomationRunsContract, async ({ body, auth }) => {
    const { runIds, mode } = body as { runIds: string[]; mode?: "current" | "same" };
    return apiOk(await bulkRetryForApi(auth.access, runIds, mode ?? "current"));
  }),
);
