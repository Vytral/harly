import { cancelRunForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { cancelAutomationRunContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(cancelAutomationRunContract, async ({ params, auth }) => apiOk(await cancelRunForApi(auth.access, params.id!, params.runId!))),
);
