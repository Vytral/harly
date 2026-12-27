import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const memberSchema = z.object({
  /** The user id that `ownerId`, hiring team and interviewer fields take. */
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
});

export const listMembersContract = defineContract({
  method: "GET",
  path: "/api/v1/members",
  operationId: "listMembers",
  summary: "List members",
  description:
    "Active members of the workspace. The email is how an integration matches its own users to Harly user ids.",
  tags: ["Members"],
  auth: { scopes: ["members:read"], keyTypes: ["secret"] },
  access: { records: "none" },
  parameters: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    }),
  },
  responses: {
    200: successEnvelopeSchema(z.array(memberSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const membersContracts = [listMembersContract] as const;
