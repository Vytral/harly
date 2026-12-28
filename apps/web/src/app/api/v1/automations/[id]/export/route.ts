import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { exportWorkflow } from "@/features/automations/portability/data";
import { parseSide } from "@/features/automations/portability/side";
import { buildRouteHandler } from "@/server/api/contracts";
import { exportAutomationContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(exportAutomationContract, async ({ params, query, auth }) => {
    const { version } = query as { version?: string };
    return apiOk(await exportWorkflow(actorForKeyRead(auth.access, auth.scopes), params.id!, version ? parseSide(version) : "draft"));
  }),
);
