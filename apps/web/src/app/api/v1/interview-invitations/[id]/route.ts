import { getInvitationForApi, presentInvitation } from "@/features/scheduling/api";
import { linkAccess, schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { getInterviewInvitationContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getInterviewInvitationContract, async ({ params, auth }) => {
    const record = await getInvitationForApi(schedulingContext(auth), params.id!);
    return apiOk(presentInvitation(record, linkAccess(auth)));
  }),
);
