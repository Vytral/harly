import { getApplicationAnswersForApi } from "@/features/applications/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { getApplicationAnswersContract } from "@/server/api/contracts/applications";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getApplicationAnswersContract, async ({ params, auth }) =>
    apiOk(
      await getApplicationAnswersForApi({
        workspaceId: auth.workspaceId,
        applicationId: params.id,
      }),
    ),
  ),
);
