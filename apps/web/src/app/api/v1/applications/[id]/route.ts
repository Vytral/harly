import {
  getApplicationForApi,
  serializeApplication,
} from "@/features/applications/service";
import { updateApplicationOwnerForApi } from "@/features/applications/ownership";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  getApplicationContract,
  updateApplicationContract,
} from "@/server/api/contracts/applications";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { apiOk, withApi } from "@/server/api/respond";
import { applicationUpdateSchema } from "@/server/api/schemas";
import { ApiError } from "@harly/api";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getApplicationContract, async ({ params, auth }) => {
    const application = await getApplicationForApi({
      workspaceId: auth.workspaceId,
      applicationId: params.id,
    });
    return apiOk(serializeApplication(application));
  }),
);

export const PATCH = withApi(
  buildRouteHandler(updateApplicationContract, async ({ params, body, auth }) => {
    const actorUserId = await resolveWorkspaceActorUserId(auth.workspaceId, auth.createdById);
    if (!actorUserId) {
      throw ApiError.unprocessable("Workspace has no owner to attribute this to.");
    }
    const application = await updateApplicationOwnerForApi({
      workspaceId: auth.workspaceId,
      applicationId: params.id,
      actorUserId,
      ownerId: applicationUpdateSchema.parse(body).ownerId,
    });
    return apiOk(serializeApplication(application));
  }),
);
