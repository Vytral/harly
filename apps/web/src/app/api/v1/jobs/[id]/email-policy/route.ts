import { getJobEmailPolicy, setJobEmailRule } from "@/features/comms/job-email-policy";
import { resolveStageActorUserId } from "@/features/pipeline/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  emailRuleWriteSchema,
  getJobEmailPolicyContract,
  updateJobEmailPolicyContract,
} from "@/server/api/contracts/candidate-email";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getJobEmailPolicyContract, async ({ params, auth }) =>
    apiOk(await getJobEmailPolicy(auth.workspaceId, params.id)),
  ),
);

export const PATCH = withApi(
  buildRouteHandler(updateJobEmailPolicyContract, async ({ params, body, auth }) =>
    apiOk(
      await setJobEmailRule({
        workspaceId: auth.workspaceId,
        jobId: params.id,
        rule: emailRuleWriteSchema.parse(body).rule,
        actorUserId: await resolveStageActorUserId(auth),
        surface: "api",
      }),
    ),
  ),
);
