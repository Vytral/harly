import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const errors = {
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
};

const feedbackRequestSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["interview", "request"]),
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  candidateName: z.string(),
  jobTitle: z.string(),
  interviewId: z.string().uuid().nullable(),
  reviewer: z.object({ id: z.string(), name: z.string() }),
  requestedByName: z.string().nullable(),
  note: z.string().nullable().describe("Null also when blind feedback keeps it from the caller."),
  dueAt: z.string(),
  overdueDays: z.number().nullable(),
  reminderCount: z.number(),
  remindedAt: z.string().nullable(),
  remind: z
    .enum(["ready", "recently", "spent"])
    .nullable()
    .describe("Whether a reminder can be sent now; null when the caller may not send one."),
});

export const listFeedbackRequestsContract = defineContract({
  method: "GET",
  path: "/api/v1/feedback-requests",
  operationId: "listFeedbackRequests",
  summary: "List outstanding feedback",
  description:
    "Feedback still owed on active applications, the most overdue first. `view`: `owed` (asked of the member who created the key), `asked` (that member asked for), `all` (needs interviews:manage). Default: the first of these the member may open. No rating or comment is ever included.",
  tags: ["Feedback"],
  auth: { scopes: ["tasks:read", "candidates:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "query", field: "jobId", resource: "job" }] },
  parameters: {
    query: z.object({
      view: z.enum(["owed", "asked", "all"]).optional(),
      overdue: z.enum(["true", "false"]).optional(),
      jobId: z.string().uuid().optional(),
      reviewerId: z.string().min(1).max(200).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: z.string().max(200).optional(),
    }),
  },
  responses: { 200: successEnvelopeSchema(z.array(feedbackRequestSchema)), 400: errorEnvelopeSchema, ...errors },
});

export const remindFeedbackRequestContract = defineContract({
  method: "POST",
  path: "/api/v1/feedback-requests/{id}/remind",
  operationId: "remindFeedbackRequest",
  summary: "Remind a reviewer now",
  description:
    "Sends the reminder the schedule would send. For whoever asked, or a member with interviews:manage: at most once a day per request and within the same maximum as the automatic reminders (409).",
  tags: ["Feedback"],
  auth: { scopes: ["tasks:write", "candidates:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "feedbackRequest" }] },
  idempotent: true,
  parameters: { path: z.object({ id: z.string().uuid() }) },
  responses: {
    200: successEnvelopeSchema(z.object({ reminderCount: z.number(), remindedAt: z.string() })),
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
    ...errors,
  },
});

export const listHiringDecisionsContract = defineContract({
  method: "GET",
  path: "/api/v1/applications/{id}/decisions",
  operationId: "listHiringDecisions",
  summary: "List hiring decisions",
  description:
    "The decisions people recorded on this application, newest first. Read only: a decision is recorded in Harly. `rationale` is withheld (`rationaleHidden`) where blind feedback withholds it on screen.",
  tags: ["Applications"],
  auth: { scopes: ["applications:read", "scorecards:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "application" }] },
  parameters: { path: z.object({ id: z.string().uuid() }) },
  responses: {
    200: successEnvelopeSchema(
      z.array(
        z.object({
          id: z.string().uuid(),
          applicationId: z.string().uuid(),
          outcome: z.enum(["advance", "hold", "do_not_proceed", "hire"]),
          rationale: z.string().nullable(),
          rationaleHidden: z.boolean(),
          reason: z.string().nullable(),
          decidedBy: z.string().nullable(),
          decidedAt: z.string(),
        }),
      ),
    ),
    ...errors,
  },
});

export const recruiterContracts = [
  listFeedbackRequestsContract,
  remindFeedbackRequestContract,
  listHiringDecisionsContract,
] as const;
