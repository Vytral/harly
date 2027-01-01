import { setStageEmailRule } from "@/features/comms/job-email-policy";
import { resolveStageActorUserId } from "@/features/pipeline/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  emailRuleWriteSchema,
  updateStageEmailPolicyContract,
} from "@/server/api/contracts/candidate-email";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PATCH = withApi(
  buildRouteHandler(updateStageEmailPolicyContract, async ({ params, body, auth }) =>
    apiOk(
      await setStageEmailRule({
        workspaceId: auth.workspaceId,
        jobId: params.id,
        stageId: params.stageId,
        rule: emailRuleWriteSchema.parse(body).rule,
        actorUserId: await resolveStageActorUserId(auth),
        surface: "api",
      }),
    ),
  ),
);
