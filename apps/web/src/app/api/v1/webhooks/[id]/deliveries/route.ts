import { parseLimit } from "@harly/api";
import type { z } from "zod";

import {
  getWebhookEndpoint,
  serializeDelivery,
} from "@/features/developers/data";
import { searchWebhookDeliveries } from "@/features/developers/delivery-log";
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
      const limit = q.limit ?? parseLimit(null);
      const { rows, nextCursor } = await searchWebhookDeliveries({
        caller: auth,
        workspaceId: auth.workspaceId,
        endpointId: params.id,
        limit,
        status: q.status,
        event: q.event,
        search: q.search,
        cursor: q.cursor,
      });
      return apiOk(rows.map(serializeDelivery), {
        pagination: { nextCursor, hasMore: nextCursor !== null, limit },
      });
    },
  ),
);
