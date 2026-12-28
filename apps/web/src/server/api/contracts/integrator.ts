import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const errors = { 401: errorEnvelopeSchema, 403: errorEnvelopeSchema, 404: errorEnvelopeSchema };

const importSchema = z.object({
  id: z.string().uuid(),
  source: z.string(),
  status: z.string(),
  phase: z.string().nullable(),
  jobId: z.string(),
  createdById: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  undoneAt: z.string().nullable(),
  counts: z.record(z.string(), z.number()),
  errorCode: z.string().nullable(),
  missing: z.array(z.string()),
});

export const listImportsContract = defineContract({
  method: "GET",
  path: "/api/v1/imports",
  operationId: "listImports",
  summary: "List imports",
  description:
    "Where each import stands: counts and codes, never files, credentials or the people in them. Your own runs, or every run for a member who manages integrations; needs candidates:edit. Newest first.",
  tags: ["Imports"],
  auth: { scopes: ["activity:read"], keyTypes: ["secret"] },
  access: { records: "scoped" },
  parameters: { query: z.object({ limit: z.coerce.number().int().min(1).max(50).optional(), cursor: z.string().max(200).optional() }) },
  responses: { 200: successEnvelopeSchema(z.array(importSchema)), ...errors },
});

export const getImportContract = defineContract({
  method: "GET",
  path: "/api/v1/imports/{id}",
  operationId: "getImport",
  summary: "Get an import",
  tags: ["Imports"],
  auth: { scopes: ["activity:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "importRun" }] },
  parameters: { path: z.object({ id: z.string().uuid() }) },
  responses: { 200: successEnvelopeSchema(importSchema), ...errors },
});

export const getApplicationEvaluationContract = defineContract({
  method: "GET",
  path: "/api/v1/applications/{id}/evaluation",
  operationId: "getApplicationEvaluation",
  summary: "Get the evaluation of an application",
  description:
    "What the application's screen shows the member who created the key. `hidden` while blind feedback withholds it. Private criteria need the `jobs:read` scope as well (`criteriaWithheld`). Read only.",
  tags: ["Applications"],
  auth: { scopes: ["applications:read", "scorecards:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "application" }] },
  parameters: { path: z.object({ id: z.string().uuid() }) },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        applicationId: z.string().uuid(),
        hidden: z.boolean(),
        score: z.number().nullable().optional(),
        recommendation: z.string().optional(),
        confidence: z.number().nullable().optional(),
        evidenceCoverage: z.number().nullable().optional(),
        requiresHumanReview: z.boolean().optional(),
        status: z.string().optional(),
        source: z.string().optional(),
        summary: z.string().nullable().optional(),
        strengths: z.array(z.string()).optional(),
        gaps: z.array(z.string()).optional(),
        criteriaVersion: z.number().nullable().optional(),
        newerCriteriaVersion: z.number().nullable().optional(),
        criteriaWithheld: z.boolean().optional(),
        criteria: z
          .array(
            z.object({
              key: z.string(),
              label: z.string(),
              required: z.boolean(),
              disqualifier: z.boolean(),
              private: z.boolean(),
              verdict: z.string(),
              machineVerdict: z.string(),
              quote: z.string().nullable(),
              quoteVerified: z.boolean().nullable(),
              missing: z.string().nullable(),
              confidence: z.string().nullable(),
              reviewed: z.boolean(),
            }),
          )
          .optional(),
      }),
    ),
    ...errors,
  },
});

export const integratorContracts = [listImportsContract, getImportContract, getApplicationEvaluationContract] as const;
