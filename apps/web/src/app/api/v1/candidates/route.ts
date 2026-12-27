import { decodeCursor, paginate, parseLimit } from "@harly/api";
import { NextResponse } from "next/server";
import type { z } from "zod";

import {
  createCandidateForApi,
  listCandidatesForApi,
  serializeCandidate,
} from "@/features/candidates/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createCandidateContract,
  listCandidatesContract,
} from "@/server/api/contracts/candidates";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { requireScope } from "@/server/api/auth";
import { paginateUpdated, updatedSinceFrom } from "@/server/api/updated-since";
import { apiOk, withApi } from "@/server/api/respond";
import { candidateCreateSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidatesContract, async ({ query, auth }) => {
    const q = query as z.infer<typeof listCandidatesContract.parameters.query>;
    // Filtering by a tag says who carries it.
    if (q.tag) requireScope(auth, "tags:read");
    const limit = q.limit ?? parseLimit(null);
    const sync = updatedSinceFrom(q.updatedSince, q.cursor);
    const rows = await listCandidatesForApi({
      workspaceId: auth.workspaceId,
      viewer: auth.access,
      email: q.email,
      q: q.q,
      tag: q.tag,
      updatedSince: sync,
      cursor: sync ? null : decodeCursor(q.cursor ?? null),
      limit,
    });
    const { items, meta } = sync
      ? paginateUpdated(rows, limit)
      : paginate(rows, limit, (candidate) => ({
          createdAt: candidate.createdAt.toISOString(),
          id: candidate.id,
        }));
    return apiOk(items.map(serializeCandidate), { pagination: meta });
  }),
);

export const POST = withApi(
  buildRouteHandler(
    createCandidateContract,
    async ({ body, auth, request }) => {
      const values = candidateCreateSchema.parse(body);
      const reservation = await reserveIdempotencyKey(request, auth, {
        path: createCandidateContract.path,
      });
      if (reservation.kind === "replay") {
        return NextResponse.json(reservation.response.body, {
          status: reservation.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      const candidate = await createCandidateForApi({
        workspaceId: auth.workspaceId,
        actorUserId: auth.access.userId,
        values,
      });
      const response = apiOk(serializeCandidate(candidate), { status: 201 });
      if (reservation.kind === "reserved") {
        await reservation.complete({
          status: response.status,
          body: await response.clone().json(),
        });
      }
      return response;
    },
  ),
);
