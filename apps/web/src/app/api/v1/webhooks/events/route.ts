import { buildRouteHandler } from "@/server/api/contracts";
import { listWebhookEventsContract } from "@/server/api/contracts/webhooks";
import { apiOk, withApi } from "@/server/api/respond";
import { webhookCatalog } from "@/server/webhooks/catalog";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listWebhookEventsContract, async () => apiOk(webhookCatalog())),
);
