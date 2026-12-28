import { getEvaluationForApi } from "@/features/evaluations/api-view";
import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { buildRouteHandler } from "@/server/api/contracts";
import { getApplicationEvaluationContract } from "@/server/api/contracts/integrator";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getApplicationEvaluationContract, async ({ params, auth }) =>
    apiOk(await getEvaluationForApi(actorForKeyRead(auth.access, auth.scopes), params.id!)),
  ),
);
