import { listVersionSummaries } from "@/features/automations/portability/data";
import { buildRouteHandler } from "@/server/api/contracts";
import { listAutomationVersionsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listAutomationVersionsContract, async ({ params, auth }) => apiOk(await listVersionSummaries(auth.access, params.id!))),
);
