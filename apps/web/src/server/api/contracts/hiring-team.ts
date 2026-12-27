import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const roleSchema = z.enum(["recruiter", "hiring_manager", "interviewer"]);

const teamMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: roleSchema,
});

const jobPath = z.object({ id: z.string().uuid() });
const memberPath = z.object({
  id: z.string().uuid(),
  userId: z.string().min(1).max(255),
});

const jobRef = {
  records: "scoped",
  refs: [{ from: "path", field: "id", resource: "job" }],
} as const;

export const listHiringTeamContract = defineContract({
  method: "GET",
  path: "/api/v1/jobs/{id}/hiring-team",
  operationId: "listHiringTeam",
  summary: "List a job's hiring team",
  tags: ["Jobs"],
  auth: { scopes: ["hiring_team:read"], keyTypes: ["secret"] },
  access: jobRef,
  parameters: { path: jobPath },
  responses: {
    200: successEnvelopeSchema(z.array(teamMemberSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const putHiringTeamMemberContract = defineContract({
  method: "PUT",
  path: "/api/v1/jobs/{id}/hiring-team/{userId}",
  operationId: "putHiringTeamMember",
  summary: "Add a hiring team member or change their role",
  description:
    "Only active members can join, and they are notified. A job keeps at least one recruiter: demoting the last one answers `409`.",
  tags: ["Jobs"],
  auth: { scopes: ["hiring_team:write"], keyTypes: ["secret"] },
  access: jobRef,
  idempotent: true,
  parameters: { path: memberPath },
  requestBody: z.object({ role: roleSchema }),
  responses: {
    200: successEnvelopeSchema(teamMemberSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const removeHiringTeamMemberContract = defineContract({
  method: "DELETE",
  path: "/api/v1/jobs/{id}/hiring-team/{userId}",
  operationId: "removeHiringTeamMember",
  summary: "Remove a hiring team member",
  description:
    "Safe to repeat: `removed` is false when the user was not on the team. Removing the last recruiter answers `409`.",
  tags: ["Jobs"],
  auth: { scopes: ["hiring_team:write"], keyTypes: ["secret"] },
  access: jobRef,
  parameters: { path: memberPath },
  responses: {
    200: successEnvelopeSchema(z.object({ removed: z.boolean() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
  },
});

export const hiringTeamContracts = [
  listHiringTeamContract,
  putHiringTeamMemberContract,
  removeHiringTeamMemberContract,
] as const;
