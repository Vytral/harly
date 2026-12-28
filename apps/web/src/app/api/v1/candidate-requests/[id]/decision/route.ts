import { offerRequestApiError, serializeOfferRequest } from "@/features/candidate-requests/api";
import { answerOfferRequest } from "@/features/candidate-requests/staff";
import { buildRouteHandler } from "@/server/api/contracts";
import { decideCandidateRequestContract } from "@/server/api/contracts/candidate-requests";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(decideCandidateRequestContract, async ({ params, body, auth }) => {
    const values = decideCandidateRequestContract.requestBody.parse(body);
    const result = await answerOfferRequest(auth.access, { id: params.id, ...values });
    if (!result.ok) throw offerRequestApiError(result.reason, result.code);
    return apiOk(serializeOfferRequest(result.request));
  }),
);
