import { extendInvitationForApi, presentInvitation } from "@/features/scheduling/api";
import { linkAccess, schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { extendInterviewInvitationContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(extendInterviewInvitationContract, async ({ params, body, auth }) => {
    const { record } = await extendInvitationForApi(
      schedulingContext(auth),
      params.id!,
      body as { expiryDays?: number; sendEmail?: boolean },
    );
    return apiOk(presentInvitation(record, linkAccess(auth)));
  }),
);
