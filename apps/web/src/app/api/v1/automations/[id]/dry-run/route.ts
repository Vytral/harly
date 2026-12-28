import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { dryRunForApi } from "@/features/automations/api";
import { buildRouteHandler } from "@/server/api/contracts";
import { dryRunAutomationContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(dryRunAutomationContract, async ({ params, body, auth }) => {
    const input = body as Omit<Parameters<typeof dryRunForApi>[1], "workflowId" | "definition"> & { definition?: "draft" | "published" };
    return apiOk(await dryRunForApi(actorForKeyRead(auth.access, auth.scopes), { ...input, workflowId: params.id!, definition: input.definition ?? "draft" }));
  }),
);
