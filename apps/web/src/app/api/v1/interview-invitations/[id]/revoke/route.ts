import { revokeInvitationForApi, presentInvitation } from "@/features/scheduling/api";
import { linkAccess, schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { revokeInterviewInvitationContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(revokeInterviewInvitationContract, async ({ params, auth }) => {
    const record = await revokeInvitationForApi(schedulingContext(auth), params.id!);
    return apiOk(presentInvitation(record, linkAccess(auth)));
  }),
);
