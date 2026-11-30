import { ApiError } from "@harly/api";

import {
  extendOfferDeadlineForApi,
  serializeOfferWithApproval,
} from "@/features/offers/service";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { buildRouteHandler } from "@/server/api/contracts";
import { extendOfferDeadlineContract } from "@/server/api/contracts/offers";
import { apiOk, withApi } from "@/server/api/respond";
import { offerDeadlineSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(extendOfferDeadlineContract, async ({ params, body, auth }) => {
    const values = offerDeadlineSchema.parse(body);
    const actorUserId = await resolveWorkspaceActorUserId(
      auth.workspaceId,
      auth.createdById,
    );
    if (!actorUserId) {
      throw ApiError.unprocessable(
        "Workspace has no owner to attribute this to.",
      );
    }

    const offer = await extendOfferDeadlineForApi({
      workspaceId: auth.workspaceId,
      actorUserId,
      offerId: params.id,
      expiresAt: new Date(values.expiresAt),
    });
    return apiOk(await serializeOfferWithApproval(offer));
  }),
);
