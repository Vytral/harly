import { ApiError } from "@harly/api";
import { NextResponse } from "next/server";

import { serializeApplication } from "@/features/applications/service";
import { refuseEmailThatDoesNotExist, withCandidateEmail } from "@/features/comms/email-choice";
import { assignPoolEntryToJobForApi } from "@/features/pool/service";
import { resolveWorkspaceActorUserId } from "@/server/api/actor";
import { buildRouteHandler } from "@/server/api/contracts";
import { assignPoolEntryContract, assignPoolEntrySchema } from "@/server/api/contracts/pool-entries";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(
    assignPoolEntryContract,
    async ({ params, body, auth, request }) => {
      const values = assignPoolEntrySchema.parse(body);
      const reservation = await reserveIdempotencyKey(request, auth);
      if (reservation.kind === "replay") {
        return NextResponse.json(reservation.response.body, {
          status: reservation.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      const actorId = await resolveWorkspaceActorUserId(
        auth.workspaceId,
        auth.createdById,
      );
      if (!actorId) {
        throw ApiError.unprocessable(
          "Workspace has no owner to attribute this to.",
        );
      }
      refuseEmailThatDoesNotExist(values.notifyCandidate);
      const application = await assignPoolEntryToJobForApi({
        workspaceId: auth.workspaceId,
        actorId,
        poolEntryId: params.id,
        jobId: values.jobId,
      });
      const bodyJson = await withCandidateEmail(serializeApplication(application), {
        workspaceId: auth.workspaceId,
        choice: values.notifyCandidate,
      });
      const response = apiOk(bodyJson, { status: 201 });
      if (reservation.kind === "reserved") {
        await reservation.complete({ status: response.status, body: bodyJson });
      }
      return response;
    },
  ),
);
