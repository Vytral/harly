import { ApiError, decodeCursor, paginate, parseLimit } from "@harly/api";
import type { z } from "zod";

import { serializeOfferRequest } from "@/features/candidate-requests/api";
import { listOfferRequests, OfferRequestForbiddenError } from "@/features/candidate-requests/staff";
import { buildRouteHandler } from "@/server/api/contracts";
import { listCandidateRequestsContract } from "@/server/api/contracts/candidate-requests";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidateRequestsContract, async ({ query, auth }) => {
    const q = query as z.infer<typeof listCandidateRequestsContract.parameters.query>;
    const limit = q.limit ?? parseLimit(null);
    const rows = await listOfferRequests(auth.access, {
      status: q.status,
      offerId: q.offerId,
      candidateId: q.candidateId,
      cursor: decodeCursor(q.cursor ?? null),
      limit: limit + 1,
    }).catch((error) => {
      if (error instanceof OfferRequestForbiddenError) {
        throw ApiError.forbidden("This needs the offers:manage permission.");
      }
      throw error;
    });
    const { items, meta } = paginate(rows, limit, (row) => ({ createdAt: row.createdAt, id: row.id }));
    return apiOk(items.map(serializeOfferRequest), { pagination: meta });
  }),
);
