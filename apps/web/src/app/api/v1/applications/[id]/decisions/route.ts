import { listHiringDecisions } from "@/features/evaluations/compare/decision-history";
import { buildRouteHandler } from "@/server/api/contracts";
import { listHiringDecisionsContract } from "@/server/api/contracts/recruiter";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listHiringDecisionsContract, async ({ params, auth }) =>
    apiOk(await listHiringDecisions(auth.access, params.id!)),
  ),
);
