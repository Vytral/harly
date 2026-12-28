import { listTemplatesForApi, saveTemplateForApi } from "@/features/scheduling/api";
import { schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createInterviewTemplateContract,
  listInterviewTemplatesContract,
} from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listInterviewTemplatesContract, async ({ auth }) =>
    apiOk(await listTemplatesForApi(schedulingContext(auth))),
  ),
);

export const POST = withApi(
  buildRouteHandler(createInterviewTemplateContract, async ({ body, auth }) => {
    const template = await saveTemplateForApi(
      schedulingContext(auth),
      body as { name: string; publicName?: string | null; rules: Record<string, unknown> },
    );
    return apiOk(template, { status: 201 });
  }),
);
