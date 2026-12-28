import { z } from "zod";

import { defineContract, type ContractDefinition } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const uuid = z.string().uuid();
const isoDateTime = z.iso.datetime({ offset: true });
const rules = z
  .record(z.string(), z.unknown())
  .describe("Booking rules, as an interview type holds them: who attends, length, mode, window and limits.");

const invitationSchema = z.object({
  id: uuid,
  applicationId: uuid,
  candidateId: uuid,
  jobId: uuid,
  templateId: uuid.nullable(),
  state: z.enum([
    "waiting",
    "times_requested",
    "booked",
    "expired",
    "revoked",
    "booked_by_team",
    "canceled",
    "on_hold",
    "closed",
  ]),
  rules,
  offeredSlots: z.array(z.string()).nullable(),
  holdsTimes: z.boolean(),
  candidateNote: z.string().nullable(),
  rescheduleCount: z.number(),
  startsAt: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  bookingUrl: z
    .string()
    .nullable()
    .describe(
      "Lets whoever holds it book, move or cancel. Null without the interviews:write scope, once the link does nothing, and in a replayed idempotent response.",
    ),
});

const templateSchema = z.object({ id: uuid, name: z.string(), publicName: z.string().nullable(), rules });

/** The link is not kept with a stored idempotent response. */
function withoutLink(body: unknown): unknown {
  const envelope = body as { data?: Record<string, unknown> };
  return envelope.data && "bookingUrl" in envelope.data
    ? { ...envelope, data: { ...envelope.data, bookingUrl: null } }
    : body;
}

const errors = {
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  422: errorEnvelopeSchema,
};
const tags = ["Interview scheduling"];
const read = { tags, auth: { scopes: ["interviews:read"] }, operation: "interview.schedule" } satisfies Partial<ContractDefinition>;
const write = { tags, auth: { scopes: ["interviews:write"] }, operation: "interview.schedule" } satisfies Partial<ContractDefinition>;
const byId = { path: z.object({ id: uuid }) };
const scoped = { records: "scoped" } as const;
const invitationRef = {
  records: "scoped",
  refs: [{ from: "path", field: "id", resource: "interviewInvitation" }],
} as const;

export const listInterviewInvitationsContract = defineContract({
  ...read,
  method: "GET",
  path: "/api/v1/interview-invitations",
  operationId: "listInterviewInvitations",
  summary: "List interview invitations",
  access: scoped,
  parameters: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
      status: z.enum(["open", "booked", "expired", "revoked"]).optional(),
      jobId: uuid.optional(),
      applicationId: uuid.optional(),
      candidateId: uuid.optional(),
    }),
  },
  responses: { 200: successEnvelopeSchema(z.array(invitationSchema)), ...errors },
});

export const createInterviewInvitationContract = defineContract({
  ...write,
  method: "POST",
  path: "/api/v1/interview-invitations",
  operationId: "createInterviewInvitation",
  summary: "Invite a candidate to book an interview",
  description:
    "Sends `templateId` or `rules`. An open invitation of the same type is returned instead of a second one (200).",
  access: { records: "scoped", refs: [{ from: "body", field: "applicationId", resource: "application" }] },
  idempotent: true,
  storedResponse: withoutLink,
  requestBody: z.strictObject({
    applicationId: uuid,
    templateId: uuid.optional(),
    rules: rules.optional(),
    offeredSlots: z.array(isoDateTime).max(10).optional().describe("Offer only these start times."),
    holdSlots: z.boolean().optional().describe("Reserve the offered times in the calendars of the panel."),
    sendEmail: z.boolean().optional().describe("Default true. False: share the link yourself."),
  }),
  responses: {
    200: successEnvelopeSchema(invitationSchema),
    201: successEnvelopeSchema(invitationSchema),
    ...errors,
  },
});

export const getInterviewInvitationContract = defineContract({
  ...read,
  method: "GET",
  path: "/api/v1/interview-invitations/{id}",
  operationId: "getInterviewInvitation",
  summary: "Get an interview invitation",
  access: invitationRef,
  parameters: byId,
  responses: { 200: successEnvelopeSchema(invitationSchema), ...errors },
});

export const resendInterviewInvitationContract = defineContract({
  ...write,
  method: "POST",
  path: "/api/v1/interview-invitations/{id}/resend",
  operationId: "resendInterviewInvitation",
  summary: "Email the same link again",
  description: "Sends at most once a minute.",
  access: invitationRef,
  idempotent: true,
  storedResponse: withoutLink,
  parameters: byId,
  responses: { 200: successEnvelopeSchema(invitationSchema), ...errors },
});

export const extendInterviewInvitationContract = defineContract({
  ...write,
  method: "POST",
  path: "/api/v1/interview-invitations/{id}/extend",
  operationId: "extendInterviewInvitation",
  summary: "Give an invitation more time",
  description: "The time to answer counts again from now. Opens an expired invitation again.",
  access: invitationRef,
  idempotent: true,
  storedResponse: withoutLink,
  parameters: byId,
  requestBody: {
    required: false,
    schema: z.strictObject({
      expiryDays: z.number().int().min(1).max(60).optional().describe("Default: the invitation's own."),
      sendEmail: z.boolean().optional().describe("Default false."),
    }),
  },
  responses: { 200: successEnvelopeSchema(invitationSchema), ...errors },
});

export const revokeInterviewInvitationContract = defineContract({
  ...write,
  method: "POST",
  path: "/api/v1/interview-invitations/{id}/revoke",
  operationId: "revokeInterviewInvitation",
  summary: "Withdraw an invitation",
  description: "The link stops working. A booked invitation is cancelled through its interview instead (409).",
  access: invitationRef,
  idempotent: true,
  parameters: byId,
  responses: { 200: successEnvelopeSchema(invitationSchema), ...errors },
});

export const listInterviewTemplatesContract = defineContract({
  ...read,
  method: "GET",
  path: "/api/v1/interview-templates",
  operationId: "listInterviewTemplates",
  summary: "List interview types",
  access: { records: "none" },
  responses: { 200: successEnvelopeSchema(z.array(templateSchema)), ...errors },
});

export const createInterviewTemplateContract = defineContract({
  ...write,
  method: "POST",
  path: "/api/v1/interview-templates",
  operationId: "createInterviewTemplate",
  summary: "Create an interview type",
  access: { records: "none" },
  idempotent: true,
  requestBody: z.strictObject({
    name: z.string().trim().min(1).max(120),
    publicName: z.string().trim().max(120).nullable().optional(),
    rules,
  }),
  responses: { 201: successEnvelopeSchema(templateSchema), ...errors },
});

export const updateInterviewTemplateContract = defineContract({
  ...write,
  method: "PATCH",
  path: "/api/v1/interview-templates/{id}",
  operationId: "updateInterviewTemplate",
  summary: "Change an interview type",
  description: "Invitations already sent keep the rules they were sent with.",
  access: { records: "none" },
  parameters: byId,
  requestBody: z.strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    publicName: z.string().trim().max(120).nullable().optional(),
    rules: rules.optional(),
  }),
  responses: { 200: successEnvelopeSchema(templateSchema), ...errors },
});

export const listInterviewSlotsContract = defineContract({
  ...read,
  method: "POST",
  path: "/api/v1/interview-slots",
  operationId: "listInterviewSlots",
  summary: "Find the times an invitation would offer",
  description: "Reads only. Send `templateId` or `rules`.",
  access: { records: "scoped", refs: [{ from: "body", field: "applicationId", resource: "application" }] },
  requestBody: z.strictObject({
    applicationId: uuid,
    templateId: uuid.optional(),
    rules: rules.optional(),
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
  }),
  responses: {
    200: successEnvelopeSchema(
      z.object({
        slots: z.array(z.string()),
        candidateTimeZone: z.string().nullable(),
        reason: z.string().nullable(),
        people: z.array(z.object({ userId: z.string(), reason: z.string().nullable() })),
      }),
    ),
    ...errors,
  },
});

export const interviewSchedulingContracts = [
  listInterviewInvitationsContract,
  createInterviewInvitationContract,
  getInterviewInvitationContract,
  resendInterviewInvitationContract,
  extendInterviewInvitationContract,
  revokeInterviewInvitationContract,
  listInterviewTemplatesContract,
  createInterviewTemplateContract,
  updateInterviewTemplateContract,
  listInterviewSlotsContract,
] as const;
