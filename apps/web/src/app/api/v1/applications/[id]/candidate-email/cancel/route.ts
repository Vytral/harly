import { apiKeyTransitionActor } from "@/features/applications/transition-actors";
import { cancelWaitingCandidateEmail } from "@/features/comms/cancel-waiting-email";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  cancelCandidateEmailContract,
  cancelCandidateEmailSchema,
} from "@/server/api/contracts/candidate-email";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(cancelCandidateEmailContract, async ({ params, body, auth }) =>
    apiOk(
      await cancelWaitingCandidateEmail({
        workspaceId: auth.workspaceId,
        applicationId: params.id,
        emailId: cancelCandidateEmailSchema.parse(body).emailId,
        actor: await apiKeyTransitionActor(auth),
        surface: "api",
      }),
    ),
  ),
);
