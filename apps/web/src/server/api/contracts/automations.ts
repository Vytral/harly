import { z } from "zod";

import { defineContract, type ContractDefinition } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const uuid = z.string().uuid();
const automationPath = z.object({ id: uuid });
const runPath = z.object({ id: uuid, runId: uuid });
const limit = z.coerce.number().int().min(1).max(50).optional();
const retryMode = z.enum(["current", "same"]);
const runIds = z.array(uuid).min(1).max(100);
/** `draft`, `published` or a stored version number. */
const side = z.string().regex(/^(draft|published|[1-9][0-9]{0,8})$/);

const automation = z.looseObject({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  enabled: z.boolean(),
  triggerEvent: z.string(),
  runsAsUserId: z.string().nullable(),
});
const run = z.looseObject({ id: z.string(), workflowId: z.string(), state: z.string() });
const record = z.record(z.string(), z.unknown());

const errors = {
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  422: errorEnvelopeSchema,
};
const ok = (schema: z.ZodTypeAny) => ({ 200: successEnvelopeSchema(schema), ...errors });
const read = { scopes: ["automations:read"], keyTypes: ["secret"] } satisfies ContractDefinition["auth"];
/** A test against a candidate shows their profile, tags and scores. */
const aboutCandidates = {
  scopes: ["automations:read", "candidates:read", "tags:read", "scorecards:read"],
  keyTypes: ["secret"],
} satisfies ContractDefinition["auth"];
/** A run's detail holds what it was about. */
const aboutRuns = {
  scopes: ["automations:read", "candidates:read", "scorecards:read"],
  keyTypes: ["secret"],
} satisfies ContractDefinition["auth"];
const write = { scopes: ["automations:write"], keyTypes: ["secret"] } satisfies ContractDefinition["auth"];
const base: Pick<ContractDefinition, "tags" | "access"> = { tags: ["Automations"], access: { records: "none" } };

const runFilters = {
  state: z.enum(["succeeded", "failed", "uncertain", "running", "waiting", "skipped", "cancelled"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  attention: z.enum(["true", "false"]).optional(),
  limit,
  cursor: z.string().optional(),
};

export const listAutomationsContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations",
  operationId: "listAutomations",
  summary: "List automations",
  auth: read,
  parameters: { query: z.object({ limit, cursor: z.string().optional() }) },
  responses: ok(z.array(automation)),
});

export const getAutomationContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}",
  operationId: "getAutomation",
  summary: "Read an automation",
  description:
    "The saved draft as a graph. Offer terms need offers:manage, private criteria jobs:view, and credentials typed into a request are masked; `withheld` says when something was left out.",
  auth: read,
  parameters: { path: automationPath },
  responses: ok(automation),
});

export const listAutomationVersionsContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/versions",
  operationId: "listAutomationVersions",
  summary: "List published versions",
  auth: read,
  parameters: { path: automationPath },
  responses: ok(z.array(z.looseObject({ version: z.number(), live: z.boolean() }))),
});

export const compareAutomationVersionsContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/versions/compare",
  operationId: "compareAutomationVersions",
  summary: "Compare two versions",
  auth: read,
  parameters: { path: automationPath, query: z.object({ from: side, to: side }) },
  responses: ok(record),
});

export const exportAutomationContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/export",
  operationId: "exportAutomation",
  summary: "Export an automation",
  description: "A file another workspace can import, without people, addresses or secret values.",
  auth: read,
  parameters: { path: automationPath, query: z.object({ version: side.optional() }) },
  responses: ok(z.object({ fileName: z.string(), content: z.string(), withheldStepIds: z.array(z.string()) })),
});

export const importAutomationContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/import",
  operationId: "importAutomation",
  summary: "Import an automation as a draft",
  description: "Nothing is published and nothing runs. With `preview`, nothing is written either.",
  auth: write,
  idempotent: true,
  requestBody: {
    maxBytes: 2_000_000,
    schema: z.object({
      content: z.string().min(1),
      mapping: z.record(z.string(), z.string().nullable()).optional(),
      preview: z.boolean().optional(),
    }),
  },
  responses: { ...ok(record), 201: successEnvelopeSchema(record) },
});

export const duplicateAutomationContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/{id}/duplicate",
  operationId: "duplicateAutomation",
  summary: "Duplicate an automation as a draft",
  auth: write,
  idempotent: true,
  parameters: { path: automationPath },
  responses: { 201: successEnvelopeSchema(z.looseObject({ id: z.string(), name: z.string() })), ...errors },
});

export const transferAutomationContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/{id}/owner",
  operationId: "transferAutomation",
  summary: "Change who an automation runs as",
  description:
    "Refused unless that member, and the key's creator, can do everything its steps do, and the creator's role reaches at least what theirs does.",
  auth: write,
  idempotent: true,
  parameters: { path: automationPath },
  requestBody: z.object({ userId: z.string().min(1) }),
  responses: ok(record),
});

export const listAllAutomationRunsContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/runs",
  operationId: "listAllAutomationRuns",
  summary: "List runs of every automation",
  description: "`attention=true` lists failed and uncertain runs nobody has acknowledged.",
  auth: read,
  parameters: { query: z.object({ ...runFilters, workflowId: uuid.optional(), candidateId: uuid.optional() }) },
  responses: ok(z.array(run)),
});

export const listAutomationRunsContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/runs",
  operationId: "listAutomationRuns",
  summary: "List the runs of an automation",
  auth: read,
  parameters: { path: automationPath, query: z.object({ ...runFilters, candidateId: uuid.optional() }) },
  responses: ok(z.array(run)),
});

export const getAutomationRunContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/runs/{runId}",
  operationId: "getAutomationRun",
  summary: "Read a run and its steps",
  auth: aboutRuns,
  parameters: { path: runPath },
  responses: ok(run.partial().extend({ steps: z.array(record) })),
});

export const retryAutomationRunContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/{id}/runs/{runId}/retry",
  operationId: "retryAutomationRun",
  summary: "Retry a failed run",
  description: "`current` (default) starts a new run on the published version; `same` resumes the failed one.",
  auth: write,
  idempotent: true,
  parameters: { path: runPath },
  requestBody: { required: false, schema: z.object({ mode: retryMode.optional() }) },
  responses: ok(z.object({ runId: z.string() })),
});

export const cancelAutomationRunContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/{id}/runs/{runId}/cancel",
  operationId: "cancelAutomationRun",
  summary: "Cancel a run",
  auth: write,
  idempotent: true,
  parameters: { path: runPath },
  responses: ok(z.object({ runId: z.string() })),
});

export const bulkRetryAutomationRunsContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/runs/retry",
  operationId: "bulkRetryAutomationRuns",
  summary: "Retry up to 100 failed runs",
  auth: write,
  idempotent: true,
  requestBody: z.object({ runIds, mode: retryMode.optional() }),
  responses: ok(z.object({ items: z.array(record) })),
});

export const acknowledgeAutomationRunsContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/runs/acknowledge",
  operationId: "acknowledgeAutomationRuns",
  summary: "Mark failed runs as dealt with",
  auth: write,
  idempotent: true,
  requestBody: z.object({ runIds }),
  responses: ok(z.object({ acknowledgedRunIds: z.array(z.string()) })),
});

export const whyAutomationDidNotRunContract = defineContract({
  ...base,
  method: "GET",
  path: "/api/v1/automations/{id}/why-not",
  operationId: "explainAutomationNotRun",
  summary: "Why an automation did not run for a candidate",
  auth: aboutCandidates,
  parameters: {
    path: automationPath,
    query: z.object({ candidateId: uuid, applicationId: uuid.optional(), at: z.string().datetime().optional() }),
  },
  responses: ok(record),
});

export const dryRunAutomationContract = defineContract({
  ...base,
  method: "POST",
  path: "/api/v1/automations/{id}/dry-run",
  operationId: "dryRunAutomation",
  summary: "Test an automation without doing anything",
  auth: aboutCandidates,
  parameters: { path: automationPath },
  requestBody: z.object({
    definition: z.enum(["draft", "published"]).optional(),
    subject: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("sample") }),
      z.object({ kind: z.literal("event"), id: z.string().min(1) }),
      z.object({ kind: z.literal("candidate"), candidateId: uuid.optional() }),
    ]),
    webhookPayload: z.unknown().optional(),
  }),
  responses: ok(record),
});

export const automationsContracts = [
  listAutomationsContract,
  listAllAutomationRunsContract,
  bulkRetryAutomationRunsContract,
  acknowledgeAutomationRunsContract,
  importAutomationContract,
  getAutomationContract,
  listAutomationVersionsContract,
  compareAutomationVersionsContract,
  exportAutomationContract,
  duplicateAutomationContract,
  transferAutomationContract,
  whyAutomationDidNotRunContract,
  dryRunAutomationContract,
  listAutomationRunsContract,
  getAutomationRunContract,
  retryAutomationRunContract,
  cancelAutomationRunContract,
] as const;
