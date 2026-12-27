import { z } from "zod";

import {
  ASSESSED_IN,
  CRITERION_TYPES,
  criteriaListSchema,
} from "@/features/evaluations/rubric-schema";
import { CRITERION_WARNING_CODES } from "@/lib/evaluation/criteria-lint";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const criterionSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(CRITERION_TYPES),
  importance: z.enum(["required", "preferred"]),
  weight: z.number().int(),
  aliases: z.array(z.string()),
  /** Years of experience, or the degree rank 1-5 for education. */
  minimumValue: z.number().int().nullable(),
  minimumEducationLevelRank: z.number().int().nullable(),
  isKnockout: z.boolean(),
  excluded: z.boolean(),
  description: z.string().nullable(),
  isPrivate: z.boolean(),
  assessedIn: z.enum(ASSESSED_IN),
  anchors: z.record(z.string(), z.string()).nullable(),
  questionKey: z.string().nullable(),
  position: z.number().int(),
  sourceProvenance: z.record(z.string(), z.unknown()).optional(),
});

const person = z.object({ id: z.string(), name: z.string() }).nullable();

const warningSchema = z.object({
  key: z.string(),
  code: z.enum(CRITERION_WARNING_CODES),
  match: z.string(),
});

const draftSchema = z.object({
  rubricId: z.string().uuid(),
  updatedAt: z.string(),
  updatedBy: person,
  basedOnVersion: z.number().int().nullable(),
  publishCriteria: z.boolean(),
  criteria: z.array(criterionSchema),
  warnings: z.array(warningSchema),
});

const versionSummarySchema = z.object({
  rubricId: z.string().uuid(),
  version: z.number().int(),
  status: z.enum(["published", "archived"]),
  publishedAt: z.string().nullable(),
  publishedBy: person,
  note: z.string().nullable(),
  publishCriteria: z.boolean(),
  basedOnVersion: z.number().int().nullable(),
  criteriaCount: z.number().int(),
});

const stateSchema = z.object({
  published: versionSummarySchema.extend({ criteria: z.array(criterionSchema) }).nullable(),
  draft: draftSchema.nullable(),
  versions: z.array(versionSummarySchema),
  implicit: z.array(criterionSchema),
  questions: z.array(z.object({ key: z.string(), label: z.string() })),
});

const idPath = z.object({ id: z.string().uuid() });
// Private criteria are team data: never for a browser-exposed key.
const jobAccess = {
  records: "scoped",
  refs: [{ from: "path", field: "id", resource: "job" }],
} as const;
const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  422: errorEnvelopeSchema,
  429: errorEnvelopeSchema,
};

export const getJobCriteriaContract = defineContract({
  method: "GET",
  path: "/api/v1/jobs/{id}/criteria",
  operationId: "getJobCriteria",
  summary: "Get a job's scoring criteria",
  description:
    "The published version, the draft, the version history and the implicit criteria of a job. Includes private criteria and guidance, so publishable keys are refused.",
  tags: ["Jobs"],
  auth: { scopes: ["jobs:read"], keyTypes: ["secret"] },
  access: jobAccess,
  parameters: { path: idPath },
  responses: { 200: successEnvelopeSchema(stateSchema), ...errors },
});

export const saveJobCriteriaDraftContract = defineContract({
  method: "PUT",
  path: "/api/v1/jobs/{id}/criteria/draft",
  operationId: "saveJobCriteriaDraft",
  summary: "Save a job's criteria draft",
  description:
    "Replace the draft with `criteria`. `expectedUpdatedAt` is the `updatedAt` of the draft you read, or null when there was none; a draft changed in the meantime answers 409. Nothing is scored on a draft until it is published.",
  tags: ["Jobs"],
  auth: { scopes: ["jobs:write"], keyTypes: ["secret"] },
  access: jobAccess,
  idempotent: true,
  parameters: { path: idPath },
  requestBody: z.strictObject({
    criteria: criteriaListSchema,
    expectedUpdatedAt: z.string().nullable(),
    /** Show the public criteria to candidates once published. */
    publishCriteria: z.boolean().optional(),
  }),
  responses: { 200: successEnvelopeSchema(draftSchema), ...errors },
});

export const publishJobCriteriaContract = defineContract({
  method: "POST",
  path: "/api/v1/jobs/{id}/criteria/publish",
  operationId: "publishJobCriteria",
  summary: "Publish a job's criteria draft",
  description:
    "Make the draft the version new evaluations use. `expectedUpdatedAt` must name the draft as you last read it. Stored scores are not recalculated. `changed` is false when the draft was identical to the published version.",
  tags: ["Jobs"],
  auth: { scopes: ["jobs:write"], keyTypes: ["secret"] },
  access: jobAccess,
  idempotent: true,
  parameters: { path: idPath },
  requestBody: z.strictObject({
    expectedUpdatedAt: z.string(),
    note: z.string().max(500).nullable().optional(),
    publishCriteria: z.boolean().optional(),
  }),
  responses: {
    200: successEnvelopeSchema(
      z.object({ rubricId: z.string().uuid(), version: z.number().int(), changed: z.boolean() }),
    ),
    ...errors,
  },
});

export const criteriaContracts = [
  getJobCriteriaContract,
  saveJobCriteriaDraftContract,
  publishJobCriteriaContract,
] as const;
