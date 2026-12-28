import { transferOwnerForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { transferAutomationContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(transferAutomationContract, async ({ params, body, auth }) => apiOk(await transferOwnerForApi(auth.access, params.id!, (body as { userId: string }).userId))),
);
