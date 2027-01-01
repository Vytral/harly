import { setStageTeamNotice } from "@/features/comms/team-notice-rules";
import { resolveStageActorUserId } from "@/features/pipeline/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  teamNoticeWriteSchema,
  updateStageTeamNoticeContract,
} from "@/server/api/contracts/team-notice";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PATCH = withApi(
  buildRouteHandler(updateStageTeamNoticeContract, async ({ params, body, auth }) =>
    apiOk(
      await setStageTeamNotice({
        workspaceId: auth.workspaceId,
        jobId: params.id,
        stageId: params.stageId,
        teamNotice: teamNoticeWriteSchema.parse(body).teamNotice,
        actorUserId: await resolveStageActorUserId(auth),
        surface: "api",
      }),
    ),
  ),
);
