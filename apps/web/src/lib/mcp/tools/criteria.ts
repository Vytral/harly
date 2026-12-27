import "server-only";

import { z } from "zod";

import {
  CriteriaError,
  getCriteria,
  getCriteriaDiff,
  getPublishImpact,
  publishDraft,
  saveDraft,
} from "@/features/evaluations/criteria";
import { evaluationCriterionInputSchema, MAX_CRITERIA } from "@/features/evaluations/rubric-schema";

import { defineMcpTool, McpToolError, type McpToolDefinition } from "../types";

// Scoring criteria of a job. The service checks permission and job scope.

const jobId = z.uuid().describe("Job id (uuid). Get it from jobs_list.");

const REFUSALS: Record<CriteriaError["code"], [string, McpToolError["code"]]> = {
  not_found: ["Job not found, or outside your access.", "not_found"],
  forbidden: ["Your Harly role does not allow this action.", "forbidden"],
  conflict: ["The draft changed since you read it. Call jobs_get_criteria again.", "conflict"],
  no_draft: ["This job has no criteria draft. Save one with jobs_save_criteria_draft.", "conflict"],
  invalid: ["Invalid criteria.", "invalid_input"],
  knockout_needs_required: ["Only a required criterion can be a knockout.", "invalid_input"],
  unknown_question: ["A criterion links to an application question this job does not have.", "invalid_input"],
};

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof CriteriaError)) throw error;
    const [message, code] = REFUSALS[error.code];
    throw new McpToolError(
      [message, error.details.key, ...(error.details.issues ?? [])].filter(Boolean).join(" "),
      code,
    );
  }
}

const jobsGetCriteria = defineMcpTool({
  name: "jobs_get_criteria",
  title: "Get scoring criteria",
  description:
    "The scoring criteria of a job: published version, draft, version history and the implicit criteria used while nothing is published. Includes private criteria and guidance, which are confidential to the hiring team: never put them in anything a candidate reads.",
  group: "jobs",
  scope: "jobs:read",
  permission: "jobs:view",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  input: z.object({ jobId }),
  run: (input) => guard(() => getCriteria(input.jobId)),
});

const jobsSaveCriteriaDraft = defineMcpTool({
  name: "jobs_save_criteria_draft",
  title: "Save scoring criteria draft",
  description:
    "Replace the criteria draft of a job. Read jobs_get_criteria first and send back every criterion to keep, with its key. Nothing is scored on a draft until jobs_publish_criteria.",
  group: "jobs",
  scope: "jobs:write",
  permission: "jobs:edit",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  input: z.object({
    jobId,
    criteria: z.array(evaluationCriterionInputSchema).min(1).max(MAX_CRITERIA).describe("The whole draft, in order."),
    expectedUpdatedAt: z
      .string()
      .nullable()
      .describe("draft.updatedAt from jobs_get_criteria, or null when there was no draft."),
    publishCriteria: z.boolean().optional().describe("Show the public criteria to candidates once published."),
  }),
  run: (input) =>
    guard(() =>
      saveDraft(input.jobId, input.criteria, input.expectedUpdatedAt, {
        publishCriteria: input.publishCriteria,
      }),
    ),
});

const jobsPublishCriteria = defineMcpTool({
  name: "jobs_publish_criteria",
  title: "Publish scoring criteria",
  description:
    "Publish the criteria draft of a job so new evaluations use it. Call with confirm false first: it returns the changes and how many stored scores would be outdated, and publishes nothing. Show that to the user and call with confirm true only after they agree. Scores are not recalculated.",
  group: "jobs",
  scope: "jobs:write",
  permission: "jobs:edit",
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  input: z.object({
    jobId,
    expectedUpdatedAt: z.string().describe("draft.updatedAt of the draft the user reviewed."),
    confirm: z.boolean().describe("False previews; true publishes, after the user agreed."),
    note: z.string().max(500).optional().describe("What changed, kept with the version."),
  }),
  run: (input) =>
    guard(async () => {
      if (!input.confirm) {
        return {
          published: false,
          changes: await getCriteriaDiff(input.jobId),
          impact: await getPublishImpact(input.jobId),
        };
      }
      const result = await publishDraft(input.jobId, {
        expectedUpdatedAt: input.expectedUpdatedAt,
        note: input.note,
      });
      return { published: true, ...result };
    }),
});

export const criteriaTools: McpToolDefinition[] = [
  jobsGetCriteria,
  jobsSaveCriteriaDraft,
  jobsPublishCriteria,
];
