import { retryRunForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { retryAutomationRunContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(retryAutomationRunContract, async ({ params, body, auth }) => {
    const { mode } = body as { mode?: "current" | "same" };
    return apiOk(await retryRunForApi(auth.access, params.id!, params.runId!, mode ?? "current"));
  }),
);
