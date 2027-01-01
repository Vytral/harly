import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { buildRouteHandler } from "@/server/api/contracts";
import { listRejectionReasonsContract } from "@/server/api/contracts/rejection-reasons";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listRejectionReasonsContract, async ({ query, auth }) => {
    const q = query as { includeArchived?: "true" | "false" };
    return apiOk(
      await listRejectionReasons(auth.workspaceId, {
        includeArchived: q.includeArchived === "true",
      }),
    );
  }),
);
