import {
  rejectApplicationForApi,
  serializeApplication,
} from "@/features/applications/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { rejectApplicationContract } from "@/server/api/contracts/applications";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";
import { apiKeyTransitionActor } from "@/features/applications/transition-actors";
import type { AppliedTransition } from "@/features/applications/transitions";
import { explicitChoice, withCandidateEmail } from "@/features/comms/email-choice";
import { applicationRejectRequestSchema } from "@harly/validators";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(
    rejectApplicationContract,
    async ({ params, body, auth, request }) => {
      const reservation = await reserveIdempotencyKey(request, auth, {
        path: rejectApplicationContract.path,
      });
      if (reservation.kind === "replay") {
        return NextResponse.json(reservation.response.body, {
          status: reservation.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      const { notifyCandidate, ...rejection } = applicationRejectRequestSchema.parse(body);
      let applied: AppliedTransition | undefined;
      const application = await rejectApplicationForApi({
        workspaceId: auth.workspaceId,
        applicationId: params.id,
        rejection,
        ...(notifyCandidate === undefined
          ? {}
          : {
            notifyCandidate: explicitChoice(notifyCandidate),
            onApplied: (result) => {
              applied = result;
            },
            }),
        actor: await apiKeyTransitionActor(auth),
      });
      const response = apiOk(
        await withCandidateEmail(serializeApplication(application), {
          workspaceId: auth.workspaceId,
          choice: notifyCandidate,
          applied,
        }),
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
