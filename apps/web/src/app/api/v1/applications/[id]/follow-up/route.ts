import { closeFollowUps, setFollowUp } from "@/features/tasks/follow-up";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  deleteFollowUpContract,
  followUpBodySchema,
  setFollowUpContract,
} from "@/server/api/contracts/tasks";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PUT = withApi(
  buildRouteHandler(setFollowUpContract, async ({ params, body, auth }) => {
    const { followUp } = await setFollowUp(auth.access, {
      ...followUpBodySchema.parse(body),
      applicationId: params.id,
    });
    return apiOk(followUp);
  }),
);

export const DELETE = withApi(
  buildRouteHandler(deleteFollowUpContract, async ({ params, query, auth }) => {
    const actor = auth.access;
    const { closed } = await closeFollowUps(actor, {
      applicationId: params.id,
      ownerId: (query as { ownerId?: string }).ownerId ?? actor.userId,
      outcome: "canceled",
    });
    return apiOk({ canceled: closed });
  }),
);
