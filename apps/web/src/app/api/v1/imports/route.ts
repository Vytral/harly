import { ApiError, decodeCursor, encodeCursor } from "@harly/api";
import type { z } from "zod";

import { pageImports, presentImport } from "@/features/imports/api";
import { ImportError } from "@/features/imports/errors";
import { buildRouteHandler } from "@/server/api/contracts";
import { listImportsContract } from "@/server/api/contracts/integrator";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listImportsContract, async ({ query, auth }) => {
    const q = query as z.infer<typeof listImportsContract.parameters.query>;
    const limit = q.limit ?? 20;
    try {
      const page = await pageImports(
        { workspaceId: auth.workspaceId, userId: auth.access.userId },
        { limit, cursor: decodeCursor(q.cursor ?? null) },
      );
      return apiOk(page.items.map(presentImport), {
        pagination: { hasMore: page.next !== null, limit, nextCursor: page.next ? encodeCursor(page.next) : null },
      });
    } catch (error) {
      if (error instanceof ImportError) throw ApiError.forbidden("Importing candidates is required to see imports.");
      throw error;
    }
  }),
);
