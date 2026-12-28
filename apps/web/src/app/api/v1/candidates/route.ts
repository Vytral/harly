import { ApiError, decodeCursor, paginate, parseLimit } from "@harly/api";
import { NextResponse } from "next/server";

import {
  createCandidateForApi,
  listCandidatesForApi,
  listSortedCandidatesForApi,
} from "@/features/candidates/service";
import { presentCandidate, presentCandidates } from "@/features/candidates/api-view";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createCandidateContract,
  listCandidatesContract,
} from "@/server/api/contracts/candidates";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { paginateUpdated, updatedSinceFrom } from "@/server/api/updated-since";
import { apiOk, withApi } from "@/server/api/respond";
import { candidateCreateSchema } from "@/server/api/schemas";

import { directoryFilter, type CandidateListQuery } from "./list";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidatesContract, async ({ query, auth, request }) => {
    const q = query as CandidateListQuery;
    const filter = directoryFilter(q, new URL(request.url).searchParams.getAll("tag"), auth);
    const limit = q.limit ?? parseLimit(null);
    const list = {
      workspaceId: auth.workspaceId,
      viewer: auth.access,
      email: q.email,
      q: q.q,
      // With `tagMode` the tags are the directory's filter instead.
      tag: q.tagMode ? undefined : q.tag,
      limit,
    };
    if (q.sort) {
      if (q.updatedSince) throw ApiError.unprocessable("Send either sort or updatedSince.");
      const page = await listSortedCandidatesForApi({ ...list, cursor: q.cursor, filter: filter! });
      return apiOk(await presentCandidates(auth.workspaceId, page.items), {
        pagination: { hasMore: page.nextCursor !== null, limit, nextCursor: page.nextCursor },
      });
    }
    const sync = updatedSinceFrom(q.updatedSince, q.cursor);
    const rows = await listCandidatesForApi({
      ...list,
      filter,
      updatedSince: sync,
      cursor: sync ? null : decodeCursor(q.cursor ?? null),
    });
    const { items, meta } = sync
      ? paginateUpdated(rows, limit)
      : paginate(rows, limit, (candidate) => ({
          createdAt: candidate.createdAt.toISOString(),
          id: candidate.id,
        }));
    return apiOk(await presentCandidates(auth.workspaceId, items), { pagination: meta });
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
      const response = apiOk(await presentCandidate(auth.workspaceId, candidate), { status: 201 });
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
