import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@harly/db";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";

const workflowHeadersSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  if (!value.trim()) return undefined;
  const parsed: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0) return null;
    const key = trimmed.slice(0, separator).trim();
    const headerValue = trimmed.slice(separator + 1).trim();
    if (!key || !headerValue) return null;
    parsed[key] = headerValue;
  }
  return parsed;
}, z.record(z.string(), z.string()).optional());

const httpRequestSchema = z.object({
  url: z.string().url(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  // The builder intentionally presents headers as one line per entry. Parse
  // that editor format at the contract boundary, while retaining support for
  // structured input from the API and older workflow definitions.
  headers: workflowHeadersSchema,
  body: z.string().optional(),
  /** Secret names referenced as {{secrets.NAME}} in headers/body. */
  secretRefs: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/)).optional(),
});

const MAX_HTTP_RESPONSE_BYTES = 64 * 1024;

const SECRET_PLACEHOLDER_REGEX = /\{\{\s*secrets\.([^}]+)\}\}/g;

const SECRET_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;

/**
 * Read at most `limit` bytes from an untrusted response. `Response.text()`
 * buffers the entire stream before callers can slice it, which made the old
 * preview cap ineffective for a large or malicious endpoint.
 */
async function readLimitedResponseBody(
  response: Response,
  limit = MAX_HTTP_RESPONSE_BYTES,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }
  if (!response.body) return { ok: true, text: "" };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

/**
 * Render an author-written template with candidate values AND workspace
 * secrets. Only `{{secrets.NAME}}` placeholders present in the raw template
 * are expanded: they are swapped for per-call random sentinels before
 * interpolation, so candidate-controlled values (e.g. a name of
 * `{{secrets.API_TOKEN}}`) can never introduce a secret reference. Sentinels
 * are replaced with plaintext last, in a single pass.
 */
async function renderTemplateWithSecrets(
  workspaceId: string,
  template: string,
  values: Parameters<typeof interpolateTemplate>[1],
  refs: string[] | undefined,
  database: typeof db,
): Promise<{ value: string; missing: string[]; invalid: string[] }> {
  const { workspaceSecrets } = await import("@harly/db");
  const { decryptSecret } = await import("@/lib/crypto");
  const nonce = randomUUID();
  const sentinels = new Map<string, string>(); // sentinel -> secret name
  const detected = [...template.matchAll(SECRET_PLACEHOLDER_REGEX)].map((match) => match[1]!.trim());
  const invalid = [...new Set(detected.filter((name) => !SECRET_NAME_REGEX.test(name)))];
  const sentinelFor = new Map<string, string>();
  const protectedTemplate = template.replace(SECRET_PLACEHOLDER_REGEX, (match, raw: string) => {
    const name = raw.trim();
    if (!SECRET_NAME_REGEX.test(name)) return match;
    let sentinel = sentinelFor.get(name);
    if (!sentinel) {
      sentinel = `\u0000secret:${nonce}:${sentinelFor.size}\u0000`;
      sentinelFor.set(name, sentinel);
      sentinels.set(sentinel, name);
    }
    return sentinel;
  });
  const interpolated = interpolateTemplate(protectedTemplate, values);

  const required = [...new Set([...(refs ?? []), ...sentinelFor.keys()])];
  if (required.length === 0) return { value: interpolated, missing: [], invalid };
  const rows = await database
    .select({ name: workspaceSecrets.name, ciphertext: workspaceSecrets.secretCiphertext, iv: workspaceSecrets.secretIv, tag: workspaceSecrets.secretTag })
    .from(workspaceSecrets)
    .where(and(
      eq(workspaceSecrets.workspaceId, workspaceId),
      inArray(workspaceSecrets.name, required),
    ))
    .limit(required.length);
  const byName = new Map(rows.map((r) => [r.name, r]));
  const missing = required.filter((name) => !byName.has(name));
  const plaintexts = new Map<string, string>();
  for (const [sentinel, name] of sentinels) {
    const row = byName.get(name);
    if (row) plaintexts.set(sentinel, decryptSecret({ ciphertext: row.ciphertext, iv: row.iv, tag: row.tag }));
  }
  const value = interpolated.replace(
    new RegExp(`\\u0000secret:${nonce}:\\d+\\u0000`, "g"),
    (sentinel) => plaintexts.get(sentinel) ?? "",
  );
  return { value, missing, invalid };
}

export default defineAction<z.infer<typeof httpRequestSchema>>({
  id: "http_request",
  version: 1,
  label: "HTTP request",
  schema: httpRequestSchema,
  output: z.object({ status: z.number().int().min(100).max(599), body: z.string() }).passthrough(),
  permission: "integrations:manage",
  category: "integrations",
  effect: "external_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["status", "body"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success", "timeout", "http_error"],
    fixture: { status: 200, body: "{\"simulated\":true}" },
  },
  manifest: {
    label: "HTTP request (Webhook)",
    description: "Make an outbound HTTP request to an external webhook or API endpoint.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "url",
        type: "string",
        required: true,
        description: "Target URL (HTTP or HTTPS, SSRF-protected).",
        format: "url",
        supportsBinding: true,
      },
      {
        name: "method",
        type: "string",
        required: true,
        description: "HTTP method.",
        enum: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        supportsBinding: false,
      },
      {
        name: "headers",
        type: "object",
        required: false,
        description: "HTTP request headers (key-value object).",
        supportsBinding: true,
      },
      {
        name: "body",
        type: "string",
        required: false,
        description: "Request body payload (JSON or string).",
        maxLength: 20000,
        supportsBinding: true,
      },
      {
        name: "secretName",
        type: "string",
        required: false,
        description: "Optional workspace secret name to inject into Bearer auth header.",
        maxLength: 100,
        supportsBinding: false,
        resourceType: "webhook_secret",
      },
    ],
    outputs: [
      { path: "status", type: "number", nullable: false, description: "HTTP response status code" },
      { path: "body", type: "string", nullable: true, description: "Response body text" },
    ],
    examples: [
      {
        description: "Notify external HR system via webhook",
        input: {
          url: { kind: "literal", value: "https://api.example.com/webhooks/candidate" },
          method: { kind: "literal", value: "POST" },
          body: { kind: "literal", value: "{\"candidateId\": \"{{candidate.id}}\"}" },
        },
      },
    ],
  },
  ui: {
    group: "External",
    icon: "webhooks",
    config: [
      { key: "url", kind: "text", required: true, placeholder: "https://api.example.com/hook" },
      { key: "method", kind: "select", options: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((value) => ({ value, literal: true as const })) },
      { key: "headers", kind: "keyval", placeholder: "Authorization: Bearer {{secrets.TOKEN}}" },
      { key: "body", kind: "textarea", placeholder: "{ \"event\": \"{{trigger.event}}\" }" },
      { key: "secretRefs", kind: "secret-refs", placeholder: "TOKEN, API_KEY" },
    ],
    bindings: [
      { path: "status", labelKey: "bindings.outputs.httpStatus", example: "200" },
      { path: "body", labelKey: "bindings.outputs.responseBody", example: "{\"ok\":true}" },
    ],
  },
  summarize: (input) => `${input.method} ${input.url}`,
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { isDemoMode } = await import("@harly/config");
    const { safeFetchWebhook } = await import("@/lib/ssrf");
    if (isDemoMode()) {
      return { success: true, data: { suppressed: true, reason: "demo_mode" } };
    }
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const { values } = await loadTemplateValues(ctx, target);
    try {
      const headerEntries = await Promise.all(
        Object.entries(input.headers ?? {}).map(async ([key, val]) => {
          const { value, missing, invalid } = await renderTemplateWithSecrets(ctx.workspaceId, val, values, input.secretRefs, database);
          if (missing.length > 0 || invalid.length > 0) return { key, val: null as string | null, missing, invalid };
          return { key, val: value, missing: [] as string[], invalid: [] as string[] };
        }),
      );
      const missingSecrets = headerEntries.flatMap((h) => h.missing);
      const invalidSecretPlaceholders = headerEntries.flatMap((h) => h.invalid);
      let body: string | undefined;
      if (input.body !== undefined) {
        const injected = await renderTemplateWithSecrets(ctx.workspaceId, input.body, values, input.secretRefs, database);
        body = injected.value;
        missingSecrets.push(...injected.missing);
        invalidSecretPlaceholders.push(...injected.invalid);
      }
      if (invalidSecretPlaceholders.length > 0) {
        return { success: false, error: `Invalid workspace secret placeholders: ${[...new Set(invalidSecretPlaceholders)].join(", ")}`, errorCode: "INVALID_SECRET_PLACEHOLDER" };
      }
      if (missingSecrets.length > 0) {
        return { success: false, error: `Missing workspace secrets: ${[...new Set(missingSecrets)].join(", ")}` };
      }

      const headers = new Headers();
      for (const entry of headerEntries) {
        if (entry.val !== null) headers.set(entry.key, entry.val);
      }
      if (!headers.has("Idempotency-Key")) headers.set("Idempotency-Key", ctx.effectKey);

      const timeout = AbortSignal.timeout(10_000);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
      const response = await safeFetchWebhook(input.url, {
        method: input.method,
        headers,
        body,
        signal,
      });
      const responseBody = await readLimitedResponseBody(response);
      if (!responseBody.ok) {
        return {
          success: false,
          error: `HTTP response exceeded the ${MAX_HTTP_RESPONSE_BYTES} byte limit.`,
          errorCode: "RESPONSE_TOO_LARGE",
          data: { status: response.status },
        };
      }
      return {
        success: response.ok,
        error: response.ok ? undefined : `HTTP ${response.status}`,
        errorCode: response.ok ? undefined : response.status === 429 ? "rate_limited" : response.status >= 500 ? "provider_5xx" : "provider_4xx",
        retryable: !response.ok && response.status === 429,
        uncertain: !response.ok && response.status >= 500,
        // The persisted preview remains intentionally small; unlike the old
        // implementation the complete body was never buffered first.
        data: { status: response.status, body: responseBody.text.slice(0, 500) },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request failed";
      return { success: false, error: message, errorCode: "network_error", uncertain: true };
    }
  },
});
