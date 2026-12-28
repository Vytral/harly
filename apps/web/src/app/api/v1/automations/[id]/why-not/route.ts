import { explainNotRunForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { whyAutomationDidNotRunContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(whyAutomationDidNotRunContract, async ({ params, query, auth }) => {
    const q = query as { candidateId: string; applicationId?: string; at?: string };
    return apiOk(await explainNotRunForApi(auth.access, { workflowId: params.id!, ...q }));
  }),
);
