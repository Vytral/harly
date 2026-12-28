import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const figures = { responses: z.number().int(), averageRating: z.number() };

export const getCandidateSurveySummaryContract = defineContract({
  method: "GET",
  path: "/api/v1/candidate-survey/summary",
  operationId: "getCandidateSurveySummary",
  summary: "Candidate survey summary",
  description:
    "Anonymous survey results. Answers count only once their month is over, in groups of at least 5 per job and month (the rest of a month together), so no filter or comparison isolates fewer than 5. `comments` is empty when a filter is used.",
  tags: ["Reports"],
  auth: { scopes: ["activity:read"], keyTypes: ["secret"] },
  access: { records: "unrestricted-only" },
  parameters: {
    query: z.object({
      jobId: z.uuid().optional(),
      from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    }),
  },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        minimumResponses: z.number().int(),
        total: z
          .object({ ...figures, clarity: z.object({ yes: z.number().int(), partly: z.number().int(), no: z.number().int() }) })
          .nullable(),
        byMonth: z.array(z.object({ ...figures, month: z.string() })),
        byJob: z.array(z.object({ ...figures, jobId: z.string(), title: z.string() })),
        comments: z.array(z.string()),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const candidateSurveyContracts = [getCandidateSurveySummaryContract] as const;
