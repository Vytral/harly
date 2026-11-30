import { ApiError } from "@harly/api";

import {
  cancelOfferApprovalForApi,
  requestOfferApprovalForApi,
  serializeOfferWithApproval,
} from "@/features/offers/service";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  cancelOfferApprovalContract,
  requestOfferApprovalContract,
} from "@/server/api/contracts/offers";
import { apiOk, withApi } from "@/server/api/respond";
import { offerApprovalRequestSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(requestOfferApprovalContract, async ({ params, body, auth }) => {
    const values = offerApprovalRequestSchema.parse(body ?? {});
    const actorUserId = await resolveWorkspaceActorUserId(
      auth.workspaceId,
      auth.createdById,
    );
    if (!actorUserId) {
      throw ApiError.unprocessable(
        "Workspace has no owner to attribute this to.",
      );
    }

    const offer = await requestOfferApprovalForApi({
      workspaceId: auth.workspaceId,
      actorUserId,
      offerId: params.id,
      note: values.note,
    });
    return apiOk(await serializeOfferWithApproval(offer));
  }),
);

export const DELETE = withApi(
  buildRouteHandler(cancelOfferApprovalContract, async ({ params, auth }) => {
    const actorUserId = await resolveWorkspaceActorUserId(
      auth.workspaceId,
      auth.createdById,
    );
    if (!actorUserId) {
      throw ApiError.unprocessable(
        "Workspace has no owner to attribute this to.",
      );
    }

    const offer = await cancelOfferApprovalForApi({
      workspaceId: auth.workspaceId,
      actorUserId,
      offerId: params.id,
    });
    return apiOk(await serializeOfferWithApproval(offer));
  }),
);
