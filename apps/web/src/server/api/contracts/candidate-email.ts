import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

/** Answered only when the request carried `notifyCandidate`. */
export const candidateEmailSchema = z.object({
  status: z.enum(["queued", "held", "skipped"]),
  reason: z
    .enum([
      "policy_never",
      "stage_off",
      "not_forward",
      "offer_not_sent",
      "needs_choice",
      "caller_skipped",
      "no_address",
      "suppressed",
      "status_hidden",
      "rejection_not_told",
      "not_applicable",
      "unchanged",
    ])
    .nullable(),
  sendAt: z.string().nullable(),
  emailId: z.string().uuid().nullable(),
});

/** Appended to the description of every operation that takes the field. */
export const NOTIFY_CANDIDATE_NOTE =
  "`notifyCandidate` states the candidate's email: `true` send, `false` do not send, `\"policy\"` follow the stage email rule. Leaving it out also follows the rule, and the response is then unchanged; with it the response adds `candidateEmail`.";
export const NO_EMAIL_NOTE =
  "This operation never emails the candidate: `notifyCandidate: true` fails with 422 and `error.details.code` `candidate_email_not_applicable`; `false` or `\"policy\"` adds `candidateEmail` to the response.";

const jobPath = z.object({ id: z.string().uuid() });
const stagePath = z.object({ id: z.string().uuid(), stageId: z.string().uuid() });
const rule = z.enum(["never", "ask", "automatic"]).nullable();
const effective = z.object({
  mode: z.enum(["never", "ask", "automatic", "legacy"]),
  source: z.enum(["stage", "job", "workspace", "none"]),
});

export const jobEmailPolicySchema = z.object({
  jobId: z.string().uuid(),
  workspaceRule: rule,
  jobRule: rule,
  jobRuleInEffect: z.boolean(),
  effective,
  delayMinutes: z.number().int(),
  statusHidden: z.boolean(),
  stages: z.array(
    z.object({
      stageId: z.string().uuid(),
      name: z.string(),
      kind: z.string(),
      rule,
      ruleInEffect: z.boolean(),
      candidateUpdatesEnabled: z.boolean(),
      effective: effective.nullable(),
      emailsByDefault: z.boolean(),
      requiresSentOffer: z.boolean(),
    }),
  ),
});

export const emailRuleWriteSchema = z.object({ rule }).strict();
export const cancelCandidateEmailSchema = z.object({ emailId: z.uuid().optional() });

const RULES =
  "The rule in force for a stage is its own, else the job's, else the workspace's (`source` says which), except that `never` is a ceiling: under a workspace or job that never sends, nothing can send, a looser rule stored below has no effect (`ruleInEffect` or `jobRuleInEffect` false) and setting one fails with 422 `stage_email_rule_not_allowed`; `legacy` means nobody chose one, and moves by API then email as they did before 0.7.0. Under `ask` and `never` a request that says nothing sends nothing; `never` also refuses `notifyCandidate: true`. Rejection emails are not governed by these rules.";

export const getJobEmailPolicyContract = defineContract({
  method: "GET",
  path: "/api/v1/jobs/{id}/email-policy",
  operationId: "getJobEmailPolicy",
  summary: "Get a job's candidate email rules",
  description: `The stage email rule in force for the job and each of its stages, and where it comes from. ${RULES}`,
  tags: ["Jobs"],
  auth: { scopes: ["jobs:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "job" }] },
  parameters: { path: jobPath },
  responses: {
    200: successEnvelopeSchema(jobEmailPolicySchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateJobEmailPolicyContract = defineContract({
  method: "PATCH",
  path: "/api/v1/jobs/{id}/email-policy",
  operationId: "updateJobEmailPolicy",
  summary: "Set a job's candidate email rule",
  description: `Sets the job's own rule; \`null\` follows the workspace. The workspace rule is set in Settings. ${RULES}`,
  tags: ["Jobs"],
  auth: { scopes: ["jobs:write"], keyTypes: ["secret"] },
  operation: "job.update",
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "job" }] },
  parameters: { path: jobPath },
  requestBody: emailRuleWriteSchema,
  responses: {
    200: successEnvelopeSchema(jobEmailPolicySchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const updateStageEmailPolicyContract = defineContract({
  method: "PATCH",
  path: "/api/v1/jobs/{id}/stages/{stageId}/email-policy",
  operationId: "updateStageEmailPolicy",
  summary: "Set a stage's candidate email rule",
  description: `Sets the stage's own rule; \`null\` follows the job. Hired, rejected and withdrawn stages take no rule (422 \`stage_has_no_stage_email\`). ${RULES}`,
  tags: ["Jobs"],
  auth: { scopes: ["stages:write"], keyTypes: ["secret"] },
  operation: "job.update",
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "job" }] },
  parameters: { path: stagePath },
  requestBody: emailRuleWriteSchema,
  responses: {
    200: successEnvelopeSchema(jobEmailPolicySchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const cancelCandidateEmailContract = defineContract({
  method: "POST",
  path: "/api/v1/applications/{id}/candidate-email/cancel",
  operationId: "cancelCandidateEmail",
  summary: "Cancel a waiting candidate email",
  description:
    "Stops the stage update email still waiting for this application (`automatic` rules wait a few minutes). Pass the `emailId` a move answered with to stop that one only. Repeating it is harmless. Rejection emails are not affected: reopen the application to stop a delayed one.",
  tags: ["Applications"],
  auth: { scopes: ["applications:write"], keyTypes: ["secret"] },
  operation: "application.move",
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "application" }] },
  idempotent: true,
  parameters: { path: z.object({ id: z.string().uuid() }) },
  requestBody: { schema: cancelCandidateEmailSchema, required: false },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        cancelled: z.boolean(),
        reason: z.enum(["nothing_waiting", "too_late"]).nullable(),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const candidateEmailContracts = [
  getJobEmailPolicyContract,
  updateJobEmailPolicyContract,
  updateStageEmailPolicyContract,
  cancelCandidateEmailContract,
] as const;
