import { NextResponse } from "next/server";
import { z } from "zod";

import { API_SCOPES } from "@harly/api";

import { apiContracts } from "@/server/api/contracts/registry";
import { jsonSchema } from "@/server/api/contracts";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { withApi } from "@/server/api/respond";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { webhookCatalog } from "@/server/webhooks/catalog";

export const runtime = "nodejs";

function baseUrl(): string {
  return getHarlyPublicOrigin();
}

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

export const GET = withApi(async (request) => {
  await enforceRateLimit(`public:openapi:${clientIp(request)}`, {
    limit: 60,
    windowMs: 60_000,
  });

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

  // What Harly sends, as OpenAPI 3.1 describes it.
  const webhooks = Object.fromEntries(
    webhookCatalog().map((event) => [
      event.name,
      {
        post: {
          summary: event.meaning,
          description: `${event.sentWhen} Signed with \`x-harly-signature-256\`.`,
          operationId: `webhook.${event.name}`,
          tags: ["Webhook events"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WebhookEnvelope" },
                example: event.example,
              },
            },
          },
          responses: { 200: { description: "Any 2xx accepts the delivery." } },
        },
      },
    ]),
  );

  const document = {
    openapi: "3.1.0",
    info: {
      title: "Harly API",
      version: process.env.HARLY_VERSION ?? "0.1.0-dev",
    },
    servers: [{ url: baseUrl() }],
    paths,
    webhooks,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "Harly API key",
        },
      },
      schemas: {
        WebhookEnvelope: {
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
        },
      },
      "x-harly-api-scopes": API_SCOPES,
    },
  };

  return NextResponse.json(document);
}, { cors: true });
