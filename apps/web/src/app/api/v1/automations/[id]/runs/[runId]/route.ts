import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { getRunForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { getAutomationRunContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getAutomationRunContract, async ({ params, auth }) => apiOk(await getRunForApi(actorForKeyRead(auth.access, auth.scopes), params.id!, params.runId!))),
);
