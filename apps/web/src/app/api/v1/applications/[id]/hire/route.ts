import { applicationHireSchema } from "@harly/validators";

import {
  hireApplicationForApi,
  serializeApplication,
} from "@/features/applications/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { hireApplicationContract } from "@/server/api/contracts/applications";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";
import { apiKeyTransitionActor } from "@/features/applications/transition-actors";
import type { AppliedTransition } from "@/features/applications/transitions";
import { refuseEmailThatDoesNotExist, withCandidateEmail } from "@/features/comms/email-choice";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(
    hireApplicationContract,
    async ({ params, body, auth, request }) => {
      const reservation = await reserveIdempotencyKey(request, auth, {
        path: hireApplicationContract.path,
      });
      if (reservation.kind === "replay") {
        return NextResponse.json(reservation.response.body, {
          status: reservation.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      const { withoutOfferReason, notifyCandidate } = applicationHireSchema.parse(body);
      refuseEmailThatDoesNotExist(notifyCandidate);
      let applied: AppliedTransition | undefined;
      const application = await hireApplicationForApi({
        workspaceId: auth.workspaceId,
        applicationId: params.id,
        withoutOfferReason,
        ...(notifyCandidate === undefined
          ? {}
          : {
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
