import { ApiError } from "@harly/api";

import { presentImport } from "@/features/imports/api";
import { ImportError } from "@/features/imports/errors";
import { getImportRun } from "@/features/imports/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { getImportContract } from "@/server/api/contracts/integrator";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getImportContract, async ({ params, auth }) => {
    try {
      return apiOk(presentImport(await getImportRun({ workspaceId: auth.workspaceId, userId: auth.access.userId }, params.id!)));
    } catch (error) {
      if (error instanceof ImportError) throw ApiError.notFound("Import not found.");
      throw error;
    }
  }),
);
