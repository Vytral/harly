import { z } from "zod";

import {
  OFFER_REQUEST_ANSWER_MAX_LENGTH,
  OFFER_REQUEST_KINDS,
  OFFER_REQUEST_STATUSES,
} from "@/features/candidate-requests/shared";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const requestSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(OFFER_REQUEST_KINDS).describe("`offer_counter` is a question about the offer, terms included."),
  status: z.enum(OFFER_REQUEST_STATUSES),
  offerId: z.string().uuid(),
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  jobId: z.string().uuid(),
  requestedDay: z.string().nullable().describe("`yyyy-mm-dd` the candidate proposed as the new respond-by date."),
  note: z.string().nullable().describe("What the candidate wrote."),
  typedName: z.string().nullable().describe("The name typed with an intent to accept. Not a signature."),
  answer: z.string().nullable().describe("The team's message to the candidate."),
  decidedAt: z.string().nullable(),
  createdAt: z.string(),
});

const listQuery = z.object({
  status: z.enum(OFFER_REQUEST_STATUSES).optional(),
  offerId: z.string().uuid().optional(),
  candidateId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
});

export const listCandidateRequestsContract = defineContract({
  method: "GET",
  path: "/api/v1/candidate-requests",
  operationId: "listCandidateRequests",
  summary: "List candidate requests about offers",
  description:
    "What candidates asked about their offers from the portal: more time, a question, or that they want to accept an offer without electronic signature. Newest first. The key's creator needs `offers:manage` and sees only jobs they can access. A request that no longer needs an answer reads `closed`.",
  tags: ["Offers"],
  auth: { scopes: ["offers:read"] },
  access: { records: "scoped" },
  parameters: { query: listQuery },
  responses: {
    200: successEnvelopeSchema(z.array(requestSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const decideCandidateRequestContract = defineContract({
  method: "POST",
  path: "/api/v1/candidate-requests/{id}/decision",
  operationId: "decideCandidateRequest",
  summary: "Answer a candidate request",
  description:
    "`approve` grants the new respond-by date (`day`, or the proposed one), replies to a question (`message` required) or confirms an intent to accept, which records the offer as accepted and also needs the key creator to hold `offers:decide` (the `offers:write` scope includes it). `decline` refuses the request with a `message`. A request is answered once: a second answer gets 409.",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "candidateRequest" }] },
  idempotent: true,
  parameters: { path: z.object({ id: z.string().uuid() }) },
  requestBody: z.object({
    decision: z.enum(["approve", "decline"]),
    message: z.string().max(OFFER_REQUEST_ANSWER_MAX_LENGTH).optional(),
    day: z.iso.date().optional().describe("New respond-by day (`yyyy-mm-dd`, end of day in the workspace time zone)."),
  }),
  responses: {
    200: successEnvelopeSchema(requestSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const candidateRequestsContracts = [
  listCandidateRequestsContract,
  decideCandidateRequestContract,
] as const;
