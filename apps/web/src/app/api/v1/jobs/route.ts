import { ApiError, decodeCursor, paginate, parseLimit } from "@harly/api";
import { NextResponse } from "next/server";

import {
  createJobForApi,
  listJobsForApi,
  serializeJobForKey,
  serializeJob,
} from "@/features/jobs/service";
import type { JobStatus } from "@/features/jobs/validation";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { requireOperation, requireScope } from "@/server/api/auth";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createJobContract,
  listJobsContract,
} from "@/server/api/contracts/jobs";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";
import { paginateUpdated, updatedSinceFrom } from "@/server/api/updated-since";
import { jobCreateSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listJobsContract, async ({ query, auth }) => {
    const q = query as {
      limit?: number;
      cursor?: string;
      status?: JobStatus;
      updatedSince?: string;
    };
    const publicOnly = auth.type === "publishable";
    // A publishable key only sees public jobs, so a draft/closed filter is moot,
    // and it is not given modification times to filter on.
    const status = publicOnly ? undefined : (q.status as JobStatus | undefined);
    const sync = publicOnly
      ? undefined
      : updatedSinceFrom(q.updatedSince, q.cursor);
    const limit = q.limit ?? parseLimit(null);
    const rows = await listJobsForApi({
      workspaceId: auth.workspaceId,
      viewer: auth.access,
      publicOnly,
      status,
      updatedSince: sync,
      cursor: sync ? null : decodeCursor(q.cursor ?? null),
      limit,
    });
    const { items, meta } = sync
      ? paginateUpdated(rows, limit)
      : paginate(rows, limit, (job) => ({
          createdAt: job.createdAt.toISOString(),
          id: job.id,
        }));
    return apiOk(items.map((job) => serializeJobForKey(job, auth.type)), { pagination: meta });
  }),
);

export const POST = withApi(
  buildRouteHandler(createJobContract, async ({ body, auth, request }) => {
    const values = jobCreateSchema.parse(body);
    // Opening a job is publishing it: it needs what the dashboard needs for it.
    if (values.status === "open") {
      requireScope(auth, "jobs:publish");
      requireOperation(auth, "job.publish");
    }
    const idempotency = await reserveIdempotencyKey(request, auth, {
      path: createJobContract.path,
    });
    if (idempotency.kind === "replay") {
      return NextResponse.json(idempotency.response.body, {
        status: idempotency.response.status,
        headers: { "Idempotent-Replayed": "true" },
      });
    }
    const actorUserId = await resolveWorkspaceActorUserId(
      auth.workspaceId,
      auth.createdById,
    );
    if (!actorUserId) {
      throw ApiError.unprocessable(
        "Workspace has no owner to attribute this to.",
      );
    }
    const job = await createJobForApi({
      workspaceId: auth.workspaceId,
      actorUserId,
      values,
    });
    const response = apiOk(serializeJob(job), { status: 201 });
    if (idempotency.kind === "reserved") {
      await idempotency.complete({
        status: response.status,
        body: await response.clone().json(),
      });
    }
    return response;
  }),
);
