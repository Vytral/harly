import { STAGE_KINDS } from "@harly/db/stage-kind";

import { repeated } from "./list-params";
import type { Application } from "@harly/db";
import { z } from "zod";

import { applicationHireSchema, applicationRejectRequestSchema } from "@harly/validators";

import {
  applicationBulkCreateSchema,
  applicationCreateSchema,
  applicationMoveSchema,
  applicationUpdateSchema,
} from "@/server/api/schemas";

import { candidateEmailSchema, NO_EMAIL_NOTE, NOTIFY_CANDIDATE_NOTE } from "./candidate-email";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const applicationSchema = z.object({
  id: z.string().uuid(),
  candidateId: z.string().uuid(),
  jobId: z.string().uuid(),
  currentStageId: z.string().uuid().nullable(),
  status: z.string(),
  source: z.string().nullable(),
  pipelineOrder: z.number(),
  /** The user accountable for the application; null when nobody owns it. */
  ownerId: z.string().nullable(),
  appliedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
/** An application as answered by the operations that take `notifyCandidate`. */
const changedApplicationSchema = applicationSchema.extend({
  candidateEmail: candidateEmailSchema.optional(),
});

const applicationPath = z.object({ id: z.string().uuid() });
const applicationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  jobId: z.string().uuid().optional(),
  status: z.enum(["active", "hired", "rejected", "withdrawn"] as const satisfies readonly Application["status"][]).optional(),
  updatedSince: z.iso.datetime({ offset: true }).optional(),
  stageId: z.string().uuid().optional(),
  candidateId: z.string().uuid().optional(),
  stageKind: repeated(z.enum(STAGE_KINDS)),
  /** A member's user id, `me` (who created the key) or `none`. */
  ownerId: repeated(z.string().trim().min(1).max(200)),
  appliedAfter: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
});

const applicationAnswersSchema = z.object({
  applicationId: z.string().uuid(),
  coverLetter: z.string().nullable(),
  answers: z.array(
    z.object({
      questionId: z.string().uuid(),
      /** The question as the candidate saw it. */
      label: z.string(),
      type: z.string(),
      answer: z.string(),
    }),
  ),
});

const bulkResultSchema = z.object({
  items: z.array(
    z.union([
      z.object({
        candidateId: z.string().uuid(),
        outcome: z.literal("created"),
        application: applicationSchema,
        candidateEmail: candidateEmailSchema.optional(),
      }),
      z.object({
        candidateId: z.string().uuid(),
        outcome: z.literal("conflict"),
        error: z.string().optional(),
        candidateEmail: candidateEmailSchema.optional(),
      }),
      z.object({
        candidateId: z.string().uuid(),
        outcome: z.literal("failed"),
        error: z.string().optional(),
        candidateEmail: candidateEmailSchema.optional(),
      }),
    ]),
  ),
  summary: z.object({
    created: z.number(),
    conflicts: z.number(),
    failed: z.number(),
  }),
});

export const listApplicationsContract = defineContract({
  method: "GET",
  path: "/api/v1/applications",
  operationId: "listApplications",
  summary: "List applications",
  description:
    "With `updatedSince` the list is ordered by last change, oldest first, instead of newest first; a `cursor` only works with the ordering that produced it.",
  tags: ["Applications"],
  auth: { scopes: ["applications:read"] },
  access: { records: "scoped" },
  parameters: { query: applicationQuery },
  responses: {
    200: successEnvelopeSchema(z.array(applicationSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const getApplicationAnswersContract = defineContract({
  method: "GET",
  path: "/api/v1/applications/{id}/answers",
  operationId: "getApplicationAnswers",
  summary: "Get application answers",
  description:
    "The cover letter and the answers to the job's form questions. Self-identification answers and consent records are never included.",
  tags: ["Applications"],
  auth: { scopes: ["applications:read"], keyTypes: ["secret"] },
  access: {
    records: "scoped",
    refs: [{ from: "path", field: "id", resource: "application" }],
  },
  parameters: { path: applicationPath },
  responses: {
    200: successEnvelopeSchema(applicationAnswersSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const createApplicationContract = defineContract({
  method: "POST",
  path: "/api/v1/applications",
  operationId: "createApplication",
  summary: "Create application",
  description: NO_EMAIL_NOTE,
  tags: ["Applications"],
  auth: { scopes: ["applications:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "body", field: "jobId", resource: "job" },
      { from: "body", field: "candidateId", resource: "candidate" },
    ],
  },
  idempotent: true,
  requestBody: applicationCreateSchema,
  responses: {
    201: successEnvelopeSchema(changedApplicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const getApplicationContract = defineContract({
  method: "GET",
  path: "/api/v1/applications/{id}",
  operationId: "getApplication",
  summary: "Get application",
  tags: ["Applications"],
  auth: { scopes: ["applications:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "application" },
    ],
  },
  parameters: { path: applicationPath },
  responses: {
    200: successEnvelopeSchema(applicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateApplicationContract = defineContract({
  method: "PATCH",
  path: "/api/v1/applications/{id}",
  operationId: "updateApplication",
  summary: "Update application",
  description:
    "Sets or clears the application's owner (`ownerId`), the recruiter accountable for it. The new owner must be an active member who can see the application's job; they are notified. The change is recorded in the activity timeline and the audit log.",
  tags: ["Applications"],
  auth: { scopes: ["applications:write"], keyTypes: ["secret"] },
  access: {
    records: "scoped",
    refs: [{ from: "path", field: "id", resource: "application" }],
  },
  parameters: { path: applicationPath },
  requestBody: applicationUpdateSchema,
  responses: {
    200: successEnvelopeSchema(applicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const moveApplicationContract = defineContract({
  method: "POST",
  path: "/api/v1/applications/{id}/move",
  operationId: "moveApplication",
  summary: "Move application",
  description: `Moves the application to a stage of its job. A destination of kind \`hired\` or \`rejected\` is a decision: it needs the \`applications:hire\` / \`applications:reject\` scope and behaves like \`/hire\` or \`/reject\` (a hired destination needs an accepted offer or \`withoutOfferReason\`, as \`/hire\` does). For a rejected stage the optional \`rejection\` carries the decision; its defaults are reason \`other\` and no candidate email. ${NOTIFY_CANDIDATE_NOTE} Where the rule is \`never\`, \`true\` fails with 422 \`stage_emails_disabled\`. For a rejected destination it is the rejection's \`sendEmail\` (both, disagreeing, fail with 422 \`candidate_email_conflict\`); for a hired or withdrawn one \`true\` fails with 422 \`candidate_email_not_applicable\`.`,
  tags: ["Applications"],
  auth: { scopes: ["applications:write"], keyTypes: ["secret"] },
  operation: "application.move",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "application" },
    ],
  },
  idempotent: true,
  parameters: { path: applicationPath },
  requestBody: applicationMoveSchema,
  responses: {
    200: successEnvelopeSchema(changedApplicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const rejectApplicationContract = defineContract({
  method: "POST",
  path: "/api/v1/applications/{id}/reject",
  operationId: "rejectApplication",
  summary: "Reject application",
  description: `Rejects the application and closes its open offers. The body is optional: without it the reason is \`other\` and the candidate receives the rejection email. Send \`reasonCode\` (a code from the workspace's rejection reasons), an internal \`note\`, \`sendEmail: false\` to reject silently, \`templateId\` to choose the email template, or \`emailDelayHours\` (0, 1, 4, 24 or 72) to hold the email back so the rejection can still be undone: reopening the application cancels an email that has not been sent. ${NOTIFY_CANDIDATE_NOTE} Here \`true\` and \`false\` are \`sendEmail\`, and \`"policy"\` keeps the default. Where the rule in force for the job is \`never\`, the application is rejected without an email, and asking for one (\`sendEmail\` or \`notifyCandidate\` \`true\`) fails with 422 \`stage_emails_disabled\`; no other stage email rule governs rejections. \`sendEmail\` and \`notifyCandidate\` disagreeing fail with 422 \`candidate_email_conflict\`.`,
  tags: ["Applications"],
  auth: { scopes: ["applications:reject"], keyTypes: ["secret"] },
  operation: "application.reject",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "application" },
    ],
  },
  idempotent: true,
  parameters: { path: applicationPath },
  requestBody: { schema: applicationRejectRequestSchema, required: false },
  responses: {
    200: successEnvelopeSchema(changedApplicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const hireApplicationContract = defineContract({
  method: "POST",
  path: "/api/v1/applications/{id}/hire",
  operationId: "hireApplication",
  summary: "Hire application",
  description: `Marks the application hired, closes its open offers and withdraws the candidate's other active applications. Hiring needs an accepted offer on the application. Without one the request fails with 422 and \`error.details.code\` \`offer_required\`, unless the body gives \`withoutOfferReason\`: the hire then goes ahead and the reason is recorded in the timeline and in the \`application.hired\` webhook (\`hiredWithoutOffer.reason\`). ${NO_EMAIL_NOTE}`,
  tags: ["Applications"],
  auth: { scopes: ["applications:hire"], keyTypes: ["secret"] },
  operation: "application.hire",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "application" },
    ],
  },
  idempotent: true,
  parameters: { path: applicationPath },
  requestBody: { schema: applicationHireSchema, required: false },
  responses: {
    200: successEnvelopeSchema(changedApplicationSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const bulkApplicationsContract = defineContract({
  method: "POST",
  path: "/api/v1/applications/bulk",
  operationId: "bulkCreateApplications",
  summary: "Bulk create applications",
  description: `${NO_EMAIL_NOTE} Each item answers for itself.`,
  tags: ["Applications"],
  auth: { scopes: ["applications:write"], keyTypes: ["secret"] },
  access: {
    records: "scoped",
    refs: [
      { from: "body", field: "jobId", resource: "job" },
    ],
  },
  idempotent: true,
  requestBody: applicationBulkCreateSchema,
  responses: {
    200: successEnvelopeSchema(bulkResultSchema),
    201: successEnvelopeSchema(bulkResultSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const applicationsContracts = [
  getApplicationAnswersContract,
  listApplicationsContract,
  createApplicationContract,
  getApplicationContract,
  updateApplicationContract,
  moveApplicationContract,
  rejectApplicationContract,
  hireApplicationContract,
  bulkApplicationsContract,
] as const;
