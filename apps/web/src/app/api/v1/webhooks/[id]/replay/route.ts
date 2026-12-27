import { NextResponse } from "next/server";

import { replayFailedWebhookDeliveries } from "@/features/developers/delivery-log";
import { buildRouteHandler } from "@/server/api/contracts";
import { replayFailedWebhookDeliveriesContract } from "@/server/api/contracts/webhooks";
import { reserveIdempotencyKey } from "@/server/api/idempotency";
import { apiOk, withApi } from "@/server/api/respond";
import { webhookBulkReplaySchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(
    replayFailedWebhookDeliveriesContract,
    async ({ params, body, auth, request }) => {
      const values = webhookBulkReplaySchema.parse(body);
      const idempotency = await reserveIdempotencyKey(request, auth);
      if (idempotency.kind === "replay") {
        return NextResponse.json(idempotency.response.body, {
          status: idempotency.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }
      const result = await replayFailedWebhookDeliveries({
        caller: auth,
        workspaceId: auth.workspaceId,
        endpointId: params.id,
        since: new Date(values.since),
        statuses: values.status,
        limit: values.limit,
      });
      const response = apiOk(result, { status: 202 });
      if (idempotency.kind === "reserved") {
        await idempotency.complete({ status: 202, body: { data: result } });
      }
      return response;
    },
  ),
);
