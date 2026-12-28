import { resendInvitationForApi, presentInvitation } from "@/features/scheduling/api";
import { linkAccess, schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { resendInterviewInvitationContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(resendInterviewInvitationContract, async ({ params, auth }) => {
    const { record } = await resendInvitationForApi(schedulingContext(auth), params.id!);
    return apiOk(presentInvitation(record, linkAccess(auth)));
  }),
);
