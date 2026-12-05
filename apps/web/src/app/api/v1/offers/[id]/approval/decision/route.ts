import { ApiError } from "@harly/api";

import {
  decideOfferApprovalForApi,
  serializeOfferWithApproval,
} from "@/features/offers/service";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { buildRouteHandler } from "@/server/api/contracts";
import { decideOfferApprovalContract } from "@/server/api/contracts/offers";
import { apiOk, withApi } from "@/server/api/respond";
import { offerApprovalDecisionSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(decideOfferApprovalContract, async ({ params, body, auth }) => {
    const values = offerApprovalDecisionSchema.parse(body);
    const actorUserId = await resolveWorkspaceActorUserId(
      auth.workspaceId,
      auth.createdById,
    );
    if (!actorUserId) {
      throw ApiError.unprocessable(
        "Workspace has no owner to attribute this to.",
      );
    }

    const offer = await decideOfferApprovalForApi({
      workspaceId: auth.workspaceId,
      actorUserId,
      offerId: params.id,
      decision: values.decision,
      comment: values.comment,
    });
    return apiOk(await serializeOfferWithApproval(offer));
  }),
);
