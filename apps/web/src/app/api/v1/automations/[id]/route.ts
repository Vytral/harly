import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { getAutomationForApi } from "@/features/automations/api";
import { AUTOMATIONS_API_GONE_MESSAGE } from "@/features/automations/status";
import { buildRouteHandler } from "@/server/api/contracts";
import { getAutomationContract } from "@/server/api/contracts/automations";
import { apiError, apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getAutomationContract, async ({ params, auth }) => apiOk(await getAutomationForApi(actorForKeyRead(auth.access, auth.scopes), params.id!))),
);

/** Editing and deleting stay out of the public API. */
const gone = withApi(async () => apiError("gone", AUTOMATIONS_API_GONE_MESSAGE));

export const PATCH = gone;
export const DELETE = gone;
