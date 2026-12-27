import { listHiringTeamForApi } from "@/features/jobs/hiring-team-core";
import { buildRouteHandler } from "@/server/api/contracts";
import { listHiringTeamContract } from "@/server/api/contracts/hiring-team";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listHiringTeamContract, async ({ params, auth }) =>
    apiOk(
      await listHiringTeamForApi({
        workspaceId: auth.workspaceId,
        jobId: params.id,
      }),
    ),
  ),
);
