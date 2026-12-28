import { duplicateWorkflow } from "@/features/automations/portability/data";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { buildRouteHandler } from "@/server/api/contracts";
import { duplicateAutomationContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(duplicateAutomationContract, async ({ params, auth }) => {
    assertNotDemo();
    return apiOk(await duplicateWorkflow(auth.access, params.id!), { status: 201 });
  }),
);
