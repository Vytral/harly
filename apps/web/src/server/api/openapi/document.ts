import "server-only";

import type { z } from "zod";

import { API_SCOPES } from "@harly/api";

import { apiContracts } from "@/server/api/contracts/registry";
import { jsonSchema } from "@/server/api/contracts/core";
import { EVENT_REGISTRY } from "@/server/events/registry";
import { webhookCatalog } from "@/server/webhooks/catalog";

import { COMPONENTS, namedSchemas, type JsonSchema } from "./components";
import { CONDITIONAL_SCOPES, SCOPE_DESCRIPTIONS } from "./scopes";

/**
 * The OpenAPI 3.1 description of the REST API and of what Harly sends to
 * webhooks, built from the contracts and the event catalogue. Served by
 * `/api/v1/openapi.json` and written to the two snapshots by
 * `pnpm generate:openapi`, which needs no server.
 */

function parameterList(contract: (typeof apiContracts)[number]) {
  const parameters: Record<string, unknown>[] = [];
  for (const [location, schema] of Object.entries(contract.parameters ?? {})) {
    const shape = schema.shape;
    for (const [name, field] of Object.entries(shape)) {
      const schema = field as z.ZodTypeAny;
      parameters.push({
        name,
        in: location,
        required: !(schema.isOptional?.() ?? false),
        schema: jsonSchema(schema),
      });
    }
  }
  return parameters;
}

function responseEntry(
  def:
    | {
        description?: string;
        examples?: Record<string, { summary?: string; value: unknown }>;
        schema?: z.ZodTypeAny;
      }
    | z.ZodTypeAny,
) {
  const response =
    "safeParse" in def
      ? { schema: def, description: undefined, examples: undefined }
      : def;
  const schema = response.schema;
  if (!schema) {
    if (!response.description) {
      throw new Error("OpenAPI response schema is missing.");
    }
    return { description: response.description };
  }
  return {
    description: response.description ?? "OK",
    content: {
      "application/json": {
        schema: jsonSchema(schema),
        ...(response.examples ? { examples: response.examples } : {}),
      },
    },
  };
}

/** The headers of every delivery, as `server/webhooks/dispatch.ts` sends them. */
const DELIVERY_HEADERS: Record<string, { name: string; description: string; required: boolean }> = {
  WebhookSignature: { name: "x-harly-signature-256", description: "HMAC SHA-256 of `<timestamp>.<body>` with the endpoint's secret, as `t=<timestamp>,v1=<hex>`.", required: true },
  WebhookNewSignature: { name: "x-harly-signature-256-new", description: "The same with the new secret, while a secret rotation is pending.", required: false },
  WebhookEvent: { name: "X-Harly-Event", description: "The event name.", required: true },
  WebhookEventId: { name: "X-Harly-Event-Id", description: "The same for every retry and replay.", required: true },
  WebhookDelivery: { name: "X-Harly-Delivery", description: "Id of this delivery.", required: true },
};

/** Receivers must accept fields added later, so no schema of theirs is closed. */
function open(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(open);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, child]) => !(key === "additionalProperties" && child === false))
      .map(([key, child]) => [key, open(child)]),
  );
}

function webhooks() {
  return Object.fromEntries(
    webhookCatalog().map((event) => [
      event.name,
      {
        post: {
          summary: event.meaning,
          description: `${event.sentWhen} Signed with \`x-harly-signature-256\`.`,
          operationId: `webhook.${event.name}`,
          tags: ["Webhook events"],
          parameters: Object.keys(DELIVERY_HEADERS).map((name) => ({ $ref: `#/components/parameters/${name}` })),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  allOf: [
                    { $ref: "#/components/schemas/WebhookEnvelope" },
                    {
                      type: "object",
                      properties: {
                        event: { const: event.name },
                        data: open(jsonSchema(EVENT_REGISTRY[event.name].payload)),
                      },
                    },
                  ],
                },
                example: event.example,
              },
            },
          },
          responses: { 200: { description: "Any 2xx accepts the delivery." } },
        },
      },
    ]),
  );
}

const WEBHOOK_ENVELOPE = {
  type: "object",
  required: ["event", "created", "workspaceId", "data"],
  properties: {
    event: { type: "string" },
    eventId: { type: ["string", "null"], description: "The same for every retry and replay." },
    eventVersion: { type: "integer" },
    schemaVersion: { type: "integer" },
    occurredAt: { type: "string", format: "date-time" },
    created: { type: "integer" },
    workspace: { type: "string" },
    workspaceId: { type: "string" },
    parentRunId: { type: ["string", "null"] },
    aggregate: { type: ["object", "null"] },
    data: { type: "object" },
  },
};

export function buildOpenApiDocument({ serverUrl, version }: { serverUrl: string; version: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const contract of apiContracts) {
    const method = contract.method.toLowerCase();
    paths[contract.path] ??= {};
    paths[contract.path][method] = {
      summary: contract.summary,
      description: contract.description,
      operationId: contract.operationId,
      tags: contract.tags ?? [],
      parameters: parameterList(contract),
      responses: Object.fromEntries(
        Object.entries(contract.responses).map(([status, def]) => [
          status,
          responseEntry(def),
        ]),
      ),
      ...(contract.requestBody
        ? {
            requestBody: {
              required: !(
                "required" in contract.requestBody &&
                contract.requestBody.required === false
              ),
              content: {
                "application/json": {
                  schema: jsonSchema(
                    "schema" in contract.requestBody
                      ? contract.requestBody.schema
                      : contract.requestBody,
                  ),
                },
              },
            },
          }
        : {}),
      ...(CONDITIONAL_SCOPES[contract.operationId]
        ? { "x-harly-conditional-scopes": CONDITIONAL_SCOPES[contract.operationId] }
        : {}),
      ...(contract.auth?.scopes?.length
        ? {
            security: [{ bearerAuth: [] }],
            "x-harly-required-scopes": contract.auth.scopes,
            ...(contract.auth.keyTypes
              ? { "x-harly-key-types": contract.auth.keyTypes }
              : {}),
          }
        : {}),
    };
  }

  const answer = (status: (code: string) => boolean) => (operationId: string) => {
    for (const methods of Object.values(paths)) {
      for (const operation of Object.values(methods) as { operationId: string; responses: Record<string, { content?: Record<string, { schema: JsonSchema }> }> }[]) {
        if (operation.operationId !== operationId) continue;
        const found = Object.entries(operation.responses).find(([code]) => status(code));
        const schema = found?.[1].content?.["application/json"]?.schema;
        if (schema) return schema;
      }
    }
    throw new Error(`OpenAPI components: no answer of ${operationId}.`);
  };
  const success = answer((code) => code.startsWith("2"));
  const refused = answer((code) => code.startsWith("4"));
  const { refer, schemas } = namedSchemas(
    Object.fromEntries(Object.entries(COMPONENTS).map(([name, pick]) => [name, pick(success, refused)])),
  );

  return {
    openapi: "3.1.0",
    info: { title: "Harly API", version },
    servers: [{ url: serverUrl }],
    paths: refer(paths) as typeof paths,
    webhooks: webhooks(),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "Harly API key",
        },
      },
      parameters: Object.fromEntries(
        Object.entries(DELIVERY_HEADERS).map(([key, header]) => [
          key,
          { in: "header", schema: { type: "string" }, ...header },
        ]),
      ),
      schemas: { ...schemas, WebhookEnvelope: WEBHOOK_ENVELOPE },
      "x-harly-api-scopes": API_SCOPES,
      // A list: the keys of a component group may not hold a colon.
      "x-harly-scope-descriptions": API_SCOPES.map((scope) => ({ scope, description: SCOPE_DESCRIPTIONS[scope] })),
    },
  };
}
