import { z } from "zod";

import {
  webhookBulkReplaySchema,
  webhookCreateSchema,
  webhookUpdateSchema,
} from "@/server/api/schemas";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const webhookSchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  description: z.string().nullable(),
  events: z.array(z.string()),
  enabled: z.boolean(),
  filters: z
    .object({ jobIds: z.array(z.string()).optional(), departments: z.array(z.string()).optional() })
    .nullable(),
  pausedAt: z.string().nullable(),
  secretSwitchAt: z.string().nullable(),
  createdAt: z.string(),
});

const deliverySchema = z.object({
  id: z.string().uuid(),
  event: z.string(),
  status: z.string(),
  attempts: z.number(),
  responseStatus: z.number().nullable(),
  lastError: z.string().nullable(),
  nextRetryAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  deadLetteredAt: z.string().nullable(),
  replayOfId: z.string().uuid().nullable(),
  createdAt: z.string(),
});

const webhookIdPath = z.object({ id: z.string().uuid() });
const webhookDeliveryPath = z.object({
  id: z.string().uuid(),
  deliveryId: z.string().uuid(),
});
const deliveryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  status: z.enum(["pending", "processing", "success", "failed", "dead_letter"]).optional(),
  event: z.string().max(120).optional(),
  search: z.string().max(200).optional(),
  cursor: z.string().max(200).optional(),
});
const attemptSchema = z.object({
  id: z.string().uuid(),
  attempt: z.number(),
  status: z.string(),
  responseStatus: z.number().nullable(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});

export const listWebhookEventsContract = defineContract({
  method: "GET",
  path: "/api/v1/webhooks/events",
  operationId: "listWebhookEvents",
  summary: "List webhook events",
  description: "Every event an endpoint can select, what it means, when it is sent and an example delivery.",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:read"] },
  access: { records: "none" },
  responses: {
    200: successEnvelopeSchema(
      z.array(
        z.object({
          name: z.string(),
          group: z.string(),
          version: z.number(),
          meaning: z.string(),
          sentWhen: z.string(),
          example: z.record(z.string(), z.unknown()),
        }),
      ),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const replayFailedWebhookDeliveriesContract = defineContract({
  method: "POST",
  path: "/api/v1/webhooks/{id}/replay",
  operationId: "replayFailedWebhookDeliveries",
  summary: "Replay failed webhook deliveries",
  description:
    "Queues again what failed since a moment, oldest first, at most 500 per call and 6 calls per endpoint in ten minutes. Each replay keeps the event id and carries `x-harly-replay-of`.",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  idempotent: true,
  parameters: { path: webhookIdPath },
  requestBody: webhookBulkReplaySchema,
  responses: {
    202: successEnvelopeSchema(
      z.object({ queued: z.number(), skipped: z.number(), hasMore: z.boolean() }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    429: errorEnvelopeSchema,
  },
});

export const listWebhooksContract = defineContract({
  method: "GET",
  path: "/api/v1/webhooks",
  operationId: "listWebhooks",
  summary: "List webhooks",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:read"] },
  access: { records: "unrestricted-only" },
  responses: {
    200: successEnvelopeSchema(z.array(webhookSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createWebhookContract = defineContract({
  method: "POST",
  path: "/api/v1/webhooks",
  operationId: "createWebhook",
  summary: "Create webhook",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  idempotent: true,
  requestBody: webhookCreateSchema,
  responses: {
    201: successEnvelopeSchema(
      z.object({
        ...webhookSchema.shape,
        secret: z.string(),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const updateWebhookContract = defineContract({
  method: "PATCH",
  path: "/api/v1/webhooks/{id}",
  operationId: "updateWebhook",
  summary: "Update webhook",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  parameters: { path: webhookIdPath },
  requestBody: webhookUpdateSchema,
  responses: {
    200: successEnvelopeSchema(webhookSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const deleteWebhookContract = defineContract({
  method: "DELETE",
  path: "/api/v1/webhooks/{id}",
  operationId: "deleteWebhook",
  summary: "Delete webhook",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  parameters: { path: webhookIdPath },
  responses: {
    200: successEnvelopeSchema(z.object({ deleted: z.boolean() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const testWebhookContract = defineContract({
  method: "POST",
  path: "/api/v1/webhooks/{id}/test",
  operationId: "testWebhook",
  summary: "Test webhook",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  idempotent: true,
  parameters: { path: webhookIdPath },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        delivered: z.boolean(),
        status: z.string(),
        deliveryId: z.string().uuid(),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const listWebhookDeliveriesContract = defineContract({
  method: "GET",
  path: "/api/v1/webhooks/{id}/deliveries",
  operationId: "listWebhookDeliveries",
  summary: "List webhook deliveries",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:read"] },
  access: { records: "unrestricted-only" },
  parameters: { path: webhookIdPath, query: deliveryQuery },
  responses: {
    200: successEnvelopeSchema(z.array(deliverySchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const replayWebhookDeliveryContract = defineContract({
  method: "POST",
  path: "/api/v1/webhooks/{id}/deliveries/{deliveryId}/replay",
  operationId: "replayWebhookDelivery",
  summary: "Replay webhook delivery",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:write"] },
  access: { records: "unrestricted-only" },
  idempotent: true,
  parameters: { path: webhookDeliveryPath },
  responses: {
    202: successEnvelopeSchema(deliverySchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    429: errorEnvelopeSchema,
  },
});

export const listWebhookDeliveryAttemptsContract = defineContract({
  method: "GET",
  path: "/api/v1/webhooks/{id}/deliveries/{deliveryId}/attempts",
  operationId: "listWebhookDeliveryAttempts",
  summary: "List webhook delivery attempts",
  tags: ["Webhooks"],
  auth: { scopes: ["webhooks:read"] },
  access: { records: "unrestricted-only" },
  parameters: { path: webhookDeliveryPath },
  responses: {
    200: successEnvelopeSchema(z.array(attemptSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const webhooksContracts = [
  listWebhookEventsContract,
  replayFailedWebhookDeliveriesContract,
  listWebhooksContract,
  createWebhookContract,
  updateWebhookContract,
  deleteWebhookContract,
  testWebhookContract,
  listWebhookDeliveriesContract,
  replayWebhookDeliveryContract,
  listWebhookDeliveryAttemptsContract,
] as const;
