import type { Offer } from "@harly/db";
import { z } from "zod";

import {
  offerApprovalDecisionSchema,
  offerApprovalRequestSchema,
  offerCreateSchema,
  offerDeadlineSchema,
  offerDecisionSchema,
  offerUpdateSchema,
} from "@/server/api/schemas";

import { candidateEmailSchema, NO_EMAIL_NOTE } from "./candidate-email";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const offerSchema = z.object({
  id: z.string().uuid(),
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  jobId: z.string().uuid(),
  status: z.string(),
  title: z.string(),
  salaryAmount: z.number().nullable(),
  currency: z.string().nullable(),
  salaryPeriod: z.string().nullable(),
  equity: z.string().nullable(),
  startDate: z.string().nullable(),
  expiresAt: z.string().nullable(),
  notes: z.string().nullable(),
  decidedAt: z.string().nullable().optional(),
  sentAt: z.string().nullable().optional(),
  declineReasonCode: z.string().nullable().optional(),
  declineReason: z.string().nullable().optional(),
  supersedesOfferId: z.string().uuid().nullable().optional(),
  letterTemplateId: z.string().uuid().nullable().optional(),
  approvedAt: z.string().nullable().optional(),
  approvalStatus: z.enum(["pending", "approved", "rejected"]).nullable().optional().describe("Approval of the current terms, derived from the latest approval round. Null when never asked, taken back, or the terms changed since they were approved."),
  termsApproved: z.boolean().optional().describe("The current terms are the ones an approver approved."),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const offerIdPath = z.object({ id: z.string().uuid() });
const offerQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  candidateId: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  status: z.enum(["draft", "sent", "accepted", "declined", "withdrawn", "expired"] as const satisfies readonly Offer["status"][]).optional(),
});

export const listOffersContract = defineContract({
  method: "GET",
  path: "/api/v1/offers",
  operationId: "listOffers",
  summary: "List offers",
  tags: ["Offers"],
  auth: { scopes: ["offers:read"] },
  access: { records: "scoped" },
  parameters: { query: offerQuery },
  responses: {
    200: successEnvelopeSchema(z.array(offerSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createOfferContract = defineContract({
  method: "POST",
  path: "/api/v1/offers",
  operationId: "createOffer",
  summary: "Create offer",
  description:
    "Creates a draft offer for an application. The application must be active, at an Offer-kind stage (or a custom stage that comes after one), and without a draft or sent offer; otherwise the request fails with 409 and `error.details.code` `application_not_active`, `offer_stage_required` or `offer_already_open`.",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  operation: "offer.create",
  access: {
    records: "scoped",
    refs: [
      { from: "body", field: "applicationId", resource: "application" },
    ],
  },
  idempotent: true,
  requestBody: offerCreateSchema,
  responses: {
    201: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const getOfferContract = defineContract({
  method: "GET",
  path: "/api/v1/offers/{id}",
  operationId: "getOffer",
  summary: "Get offer",
  tags: ["Offers"],
  auth: { scopes: ["offers:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  parameters: { path: offerIdPath },
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateOfferContract = defineContract({
  method: "PATCH",
  path: "/api/v1/offers/{id}",
  operationId: "updateOffer",
  summary: "Update offer",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  parameters: { path: offerIdPath },
  requestBody: offerUpdateSchema,
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const sendOfferContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/send",
  operationId: "sendOffer",
  summary: "Send offer",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  operation: "offer.send",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const decideOfferContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/decision",
  operationId: "decideOffer",
  summary: "Decide offer",
  description: NO_EMAIL_NOTE,
  tags: ["Offers"],
  auth: { scopes: ["offers:decide"] },
  operation: "offer.decide",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  requestBody: offerDecisionSchema,
  responses: {
    200: successEnvelopeSchema(offerSchema.extend({ candidateEmail: candidateEmailSchema.optional() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
  },
});

export const withdrawOfferContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/withdraw",
  operationId: "withdrawOffer",
  summary: "Withdraw offer",
  tags: ["Offers"],
  auth: { scopes: ["offers:decide"] },
  operation: "offer.withdraw",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const requestOfferApprovalContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/approval",
  operationId: "requestOfferApproval",
  summary: "Request offer approval",
  description:
    "Ask the approvers to review a draft offer's current terms. Only when the workspace requires approval. The offer stays a `draft` with `approvalStatus` `pending` and cannot be sent or edited until it is approved, rejected or the request is cancelled.",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  requestBody: offerApprovalRequestSchema,
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
  },
});

export const cancelOfferApprovalContract = defineContract({
  method: "DELETE",
  path: "/api/v1/offers/{id}/approval",
  operationId: "cancelOfferApproval",
  summary: "Cancel an approval request",
  description: "Take back a pending approval request so the draft can be edited again.",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  parameters: { path: offerIdPath },
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
  },
});

export const decideOfferApprovalContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/approval/decision",
  operationId: "decideOfferApproval",
  summary: "Approve or reject an offer",
  description:
    "Approve or reject an offer whose `approvalStatus` is `pending`. The key's creator must hold the `offers:approve` permission and cannot be the person who requested the approval. Rejecting needs a comment.",
  tags: ["Offers"],
  auth: { scopes: ["offers:approve"] },
  operation: "offer.approve",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  requestBody: offerApprovalDecisionSchema,
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const extendOfferDeadlineContract = defineContract({
  method: "POST",
  path: "/api/v1/offers/{id}/deadline",
  operationId: "extendOfferDeadline",
  summary: "Extend the offer deadline",
  description:
    "Move the respond-by date (`expiresAt`) of a `sent` or `expired` offer to a later one. The letter and signature request are rebuilt for the new date, reminders restart and the candidate is notified. An expired offer is reopened.",
  tags: ["Offers"],
  auth: { scopes: ["offers:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "offer" },
    ],
  },
  idempotent: true,
  parameters: { path: offerIdPath },
  requestBody: offerDeadlineSchema,
  responses: {
    200: successEnvelopeSchema(offerSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const offersContracts = [
  listOffersContract,
  createOfferContract,
  getOfferContract,
  updateOfferContract,
  sendOfferContract,
  decideOfferContract,
  withdrawOfferContract,
  requestOfferApprovalContract,
  cancelOfferApprovalContract,
  decideOfferApprovalContract,
  extendOfferDeadlineContract,
] as const;
