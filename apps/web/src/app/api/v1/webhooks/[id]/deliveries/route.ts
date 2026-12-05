import { parseLimit } from "@harly/api";
import type { z } from "zod";

import {
  getWebhookEndpoint,
  listWebhookDeliveries,
  serializeDelivery,
} from "@/features/developers/data";
import { buildRouteHandler } from "@/server/api/contracts";
import { listWebhookDeliveriesContract } from "@/server/api/contracts/webhooks";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(
    listWebhookDeliveriesContract,
    async ({ query, params, auth }) => {
      const q = query as z.infer<typeof listWebhookDeliveriesContract.parameters.query>;
      await getWebhookEndpoint({
        workspaceId: auth.workspaceId,
        id: params.id,
      });
      const deliveries = await listWebhookDeliveries({
        caller: auth,
        workspaceId: auth.workspaceId,
        endpointId: params.id,
        limit: q.limit ?? parseLimit(null),
        status: q.status,
      });
      return apiOk(deliveries.map(serializeDelivery));
    },
  ),
);
