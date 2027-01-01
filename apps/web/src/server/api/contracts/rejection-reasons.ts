import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

export const listRejectionReasonsContract = defineContract({
  method: "GET",
  path: "/api/v1/rejection-reasons",
  operationId: "listRejectionReasons",
  summary: "List rejection reasons",
  description:
    "The codes `/applications/{id}/reject` accepts, in display order. Add `includeArchived=true` to label older rejections.",
  tags: ["Applications"],
  // Publishable keys hold `jobs:read` and travel in browser code.
  auth: { scopes: ["jobs:read"], keyTypes: ["secret"] },
  access: { records: "none" },
  parameters: {
    query: z.object({ includeArchived: z.enum(["true", "false"]).optional() }),
  },
  responses: {
    200: successEnvelopeSchema(
      z.array(
        z.object({
          code: z.string(),
          label: z.string(),
          archived: z.boolean(),
        }),
      ),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const rejectionReasonsContracts = [listRejectionReasonsContract] as const;
