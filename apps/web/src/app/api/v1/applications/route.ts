import { decodeCursor, paginate, parseLimit } from "@harly/api";
import { NextResponse } from "next/server";
import type { z } from "zod";

import {
  createApplicationForApi,
  listApplicationsForApi,
  serializeApplication,
} from "@/features/applications/service";
import { refuseEmailThatDoesNotExist, withCandidateEmail } from "@/features/comms/email-choice";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createApplicationContract,
  listApplicationsContract,
} from "@/server/api/contracts/applications";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";
import { paginateUpdated, updatedSinceFrom } from "@/server/api/updated-since";
import { applicationCreateSchema } from "@/server/api/schemas";

export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = withApi(
  buildRouteHandler(listApplicationsContract, async ({ query, auth }) => {
    const q = query as z.infer<typeof listApplicationsContract.parameters.query>;
    const limit = q.limit ?? parseLimit(null);
    const sync = updatedSinceFrom(q.updatedSince, q.cursor);
    const rows = await listApplicationsForApi({
      workspaceId: auth.workspaceId,
      viewer: auth.access,
      jobId: q.jobId ?? undefined,
      status: q.status,
      stageId: q.stageId,
      candidateId: q.candidateId,
      stageKind: q.stageKind,
      ownerId: q.ownerId?.map((owner) => (owner === "me" ? auth.access.userId : owner)),
      appliedAfter: q.appliedAfter ? new Date(q.appliedAfter) : undefined,
      updatedSince: sync,
      cursor: sync ? null : decodeCursor(q.cursor ?? null),
      limit,
    });
    const { items, meta } = sync
      ? paginateUpdated(rows, limit)
      : paginate(rows, limit, (application) => ({
          createdAt: application.createdAt.toISOString(),
          id: application.id,
        }));
    return apiOk(items.map(serializeApplication), { pagination: meta });
  }),
);

export const POST = withApi(
  buildRouteHandler(
    createApplicationContract,
    async ({ body, auth, request }) => {
      const values = applicationCreateSchema.parse(body);
      const reservation = await reserveIdempotencyKey(request, auth, {
        path: createApplicationContract.path,
      });
      if (reservation.kind === "replay") {
        return NextResponse.json(reservation.response.body, {
          status: reservation.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      refuseEmailThatDoesNotExist(values.notifyCandidate);
      const application = await createApplicationForApi({
        workspaceId: auth.workspaceId,
        jobId: values.jobId,
        candidateId: values.candidateId,
        source: values.source,
      });
      const response = apiOk(
        await withCandidateEmail(serializeApplication(application), {
          workspaceId: auth.workspaceId,
          choice: values.notifyCandidate,
        }),
        { status: 201 },
      );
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
