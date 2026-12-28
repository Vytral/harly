import { getJobTeamNotices } from "@/features/comms/team-notice-rules";
import { buildRouteHandler } from "@/server/api/contracts";
import { getJobTeamNoticesContract } from "@/server/api/contracts/team-notice";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getJobTeamNoticesContract, async ({ params, auth }) =>
    apiOk(await getJobTeamNotices(auth.workspaceId, params.id)),
  ),
);
