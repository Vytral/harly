import { ApiError, decodeCursor, paginate, parseLimit } from "@harly/api";
import type { z } from "zod";

import { listCandidateCommunications } from "@/features/comms/log";
import { communicationCursorSchema, serializeCommunication } from "@/features/comms/log-api";
import { buildRouteHandler } from "@/server/api/contracts";
import { listCandidateCommunicationsContract } from "@/server/api/contracts/candidates";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidateCommunicationsContract, async ({ params, query, auth }) => {
    const q = query as z.infer<typeof listCandidateCommunicationsContract.parameters.query>;
    const limit = q.limit ?? parseLimit(null);
    const raw = decodeCursor(q.cursor ?? null);
    const cursor = raw ? communicationCursorSchema.safeParse(raw) : null;
    if (cursor && !cursor.success) throw ApiError.badRequest("Invalid `cursor`.");
    const rows = await listCandidateCommunications(auth.access, params.id, {
      applicationId: q.applicationId,
      cursor: cursor?.data,
      limit,
    });
    if (!rows) throw ApiError.notFound("Candidate not found.");
    const { items, meta } = paginate(rows, limit, (row) => ({ createdAt: row.at, id: row.id }));
    return apiOk(items.map(serializeCommunication), { pagination: meta });
  }),
);
