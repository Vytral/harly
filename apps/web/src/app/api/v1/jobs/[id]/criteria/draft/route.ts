import { saveDraft } from "@/features/evaluations/criteria";
import { criteriaApiError } from "@/features/evaluations/criteria-api";
import { buildRouteHandler } from "@/server/api/contracts";
import { saveJobCriteriaDraftContract } from "@/server/api/contracts/criteria";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PUT = withApi(
  buildRouteHandler(saveJobCriteriaDraftContract, async ({ params, body, auth }) => {
    const { criteria, expectedUpdatedAt, publishCriteria } = saveJobCriteriaDraftContract.requestBody.parse(body);
    const draft = await saveDraft(params.id, criteria, expectedUpdatedAt, { publishCriteria }, auth.access).catch(
      criteriaApiError,
    );
    return apiOk(draft);
  }),
);
