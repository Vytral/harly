import { acknowledgeRunsForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { acknowledgeAutomationRunsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(acknowledgeAutomationRunsContract, async ({ body, auth }) => apiOk(await acknowledgeRunsForApi(auth.access, (body as { runIds: string[] }).runIds))),
);
