import { surveySummary } from "@/features/survey/report";
import { buildRouteHandler } from "@/server/api/contracts";
import { getCandidateSurveySummaryContract } from "@/server/api/contracts/candidate-survey";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getCandidateSurveySummaryContract, async ({ query, auth }) =>
    apiOk(await surveySummary(auth.workspaceId, query as { jobId?: string; from?: string })),
  ),
);
