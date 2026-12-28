import { actorForKeyRead } from "@/features/workspaces/connection-view";
import { diffVersions } from "@/features/automations/portability/data";
import { parseSide } from "@/features/automations/portability/side";
import { buildRouteHandler } from "@/server/api/contracts";
import { compareAutomationVersionsContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(compareAutomationVersionsContract, async ({ params, query, auth }) => {
    const { from, to } = query as { from: string; to: string };
    return apiOk(await diffVersions(actorForKeyRead(auth.access, auth.scopes), params.id!, parseSide(from), parseSide(to)));
  }),
);
