import { publishDraft } from "@/features/evaluations/criteria";
import { criteriaApiError } from "@/features/evaluations/criteria-api";
import { buildRouteHandler } from "@/server/api/contracts";
import { publishJobCriteriaContract } from "@/server/api/contracts/criteria";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(publishJobCriteriaContract, async ({ params, body, auth }) => {
    const input = publishJobCriteriaContract.requestBody.parse(body);
    return apiOk(await publishDraft(params.id, input, auth.access).catch(criteriaApiError));
  }),
);
