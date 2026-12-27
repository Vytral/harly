import { getCriteria } from "@/features/evaluations/criteria";
import { criteriaApiError } from "@/features/evaluations/criteria-api";
import { buildRouteHandler } from "@/server/api/contracts";
import { getJobCriteriaContract } from "@/server/api/contracts/criteria";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getJobCriteriaContract, async ({ params, auth }) =>
    apiOk(await getCriteria(params.id, auth.access).catch(criteriaApiError)),
  ),
);
