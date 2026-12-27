import { decodeCursor, paginate, parseLimit } from "@harly/api";

import { listMembersForApi } from "@/features/workspaces/members-api";
import { buildRouteHandler } from "@/server/api/contracts";
import { listMembersContract } from "@/server/api/contracts/members";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listMembersContract, async ({ query, auth }) => {
    const q = query as { limit?: number; cursor?: string };
    const limit = q.limit ?? parseLimit(null);
    const rows = await listMembersForApi({
      workspaceId: auth.workspaceId,
      after: decodeCursor(q.cursor ?? null)?.id,
      limit,
    });
    // Ordered by user id alone, so the cursor needs no timestamp.
    const { items, meta } = paginate(rows, limit, (member) => ({
      createdAt: "",
      id: member.id,
    }));
    return apiOk(items, { pagination: meta });
  }),
);
