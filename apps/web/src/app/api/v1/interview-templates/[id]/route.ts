import { saveTemplateForApi } from "@/features/scheduling/api";
import { schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { updateInterviewTemplateContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PATCH = withApi(
  buildRouteHandler(updateInterviewTemplateContract, async ({ params, body, auth }) => {
    const values = body as { name?: string; publicName?: string | null; rules?: Record<string, unknown> };
    return apiOk(await saveTemplateForApi(schedulingContext(auth), { ...values, id: params.id! }));
  }),
);
