import { ApiError } from "@harly/api";

import {
  listHiringTeamForApi,
  removeHiringTeamUser,
  setHiringTeamMember,
  type HiringTeamFailure,
} from "@/features/jobs/hiring-team-core";
import type { ApiKeyContext } from "@/server/api/auth";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  putHiringTeamMemberContract,
  removeHiringTeamMemberContract,
} from "@/server/api/contracts/hiring-team";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

function failure(code: HiringTeamFailure): ApiError {
  return code === "lastRecruiter"
    ? ApiError.conflict("A job keeps at least one recruiter.")
    : ApiError.unprocessable("The user is not an active member of this workspace.");
}

const actor = (auth: ApiKeyContext) => ({ userId: auth.access.userId });

export const PUT = withApi(
  buildRouteHandler(
    putHiringTeamMemberContract,
    async ({ params, body, auth }) => {
      const target = {
        workspaceId: auth.workspaceId,
        jobId: params.id,
        userId: params.userId,
      };
      const outcome = await setHiringTeamMember({
        ...target,
        role: (body as { role: "recruiter" | "hiring_manager" | "interviewer" }).role,
        actor: actor(auth),
      });
      if (!outcome.ok) throw failure(outcome.code);
      const team = await listHiringTeamForApi(target);
      return apiOk(team.find((member) => member.userId === params.userId)!);
    },
  ),
);

export const DELETE = withApi(
  buildRouteHandler(removeHiringTeamMemberContract, async ({ params, auth }) => {
    const outcome = await removeHiringTeamUser({
      workspaceId: auth.workspaceId,
      jobId: params.id,
      userId: params.userId,
      actor: actor(auth),
    });
    if (!outcome.ok) throw failure(outcome.code);
    return apiOk({ removed: outcome.removed });
  }),
);
