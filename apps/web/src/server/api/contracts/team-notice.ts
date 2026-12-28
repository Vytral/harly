import { z } from "zod";

import { teamNoticeSchema } from "@/features/comms/team-notice";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const jobPath = z.object({ id: z.string().uuid() });
const stagePath = z.object({ id: z.string().uuid(), stageId: z.string().uuid() });

export const jobTeamNoticesSchema = z.object({
  jobId: z.string().uuid(),
  stages: z.array(
    z.object({
      stageId: z.string().uuid(),
      name: z.string(),
      kind: z.string(),
      teamNotice: teamNoticeSchema.nullable(),
    }),
  ),
});

export const teamNoticeWriteSchema = z.object({ teamNotice: teamNoticeSchema.nullable() }).strict();

const RULE =
  "A stage's team rule says who of the team is told when an application moves into it: the application's owner, the hiring team, hiring team roles and named members (`userIds`, from `/members`). It is internal: the candidate is never told, and stage email rules, `never` included, do not govern it. Only members who may see the candidate are told.";

export const getJobTeamNoticesContract = defineContract({
  method: "GET",
  path: "/api/v1/jobs/{id}/team-notices",
  operationId: "getJobTeamNotices",
  summary: "Get a job's team rules",
  description: RULE,
  tags: ["Jobs"],
  auth: { scopes: ["jobs:read"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "job" }] },
  parameters: { path: jobPath },
  responses: {
    200: successEnvelopeSchema(jobTeamNoticesSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateStageTeamNoticeContract = defineContract({
  method: "PATCH",
  path: "/api/v1/jobs/{id}/stages/{stageId}/team-notice",
  operationId: "updateStageTeamNotice",
  summary: "Set a stage's team rule",
  description: `Replaces the stage's rule; \`null\` clears it. Naming someone who is not an active member fails with 422 \`unknown_member\`. ${RULE}`,
  tags: ["Jobs"],
  auth: { scopes: ["stages:write"], keyTypes: ["secret"] },
  operation: "job.update",
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "job" }] },
  parameters: { path: stagePath },
  requestBody: teamNoticeWriteSchema,
  responses: {
    200: successEnvelopeSchema(jobTeamNoticesSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const teamNoticeContracts = [
  getJobTeamNoticesContract,
  updateStageTeamNoticeContract,
] as const;
