import { z } from "zod";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const aiScoreSchema = z.object({
  /** Explicit application target; otherwise inferred from trigger. */
  applicationId: z.string().uuid().optional(),
}).passthrough();

export default defineAction<z.infer<typeof aiScoreSchema>>({
  id: "ai_score",
  version: 1,
  label: "Score candidate with AI",
  schema: aiScoreSchema,
  output: z.object({
        applicationId: id,
        score: z.number().nullable(),
        evidenceCoverage: z.number().nullable().optional(),
        evidenceCoverageBasis: z.string().nullable().optional(),
        recommendation: z.string(),
        evaluationId: id.optional(),
      }).passthrough(),
  permission: "candidates:edit",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "score", "evidenceCoverage", "evidenceCoverageBasis", "recommendation", "evaluationId"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1",
        score: 85,
        evidenceCoverage: 80,
        evidenceCoverageBasis: "published_criteria_weight",
        recommendation: "strong_yes",
        evaluationId: "sim-eval-00000000-0000-4000-8000-000000000001" },
  },
  manifest: {
    label: "Score with AI",
    description: "Evaluate candidate match against job requirements and generate a fit score.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "applicationId",
        type: "string",
        required: false,
        description: "Application ID. Inferred from trigger event if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Target application ID" },
      { path: "score", type: "number", nullable: true, description: "Candidate match score. Null when there is too little evidence to score." },
      { path: "evidenceCoverage", type: "number", nullable: true, description: "Share (0-100) with evidence. A separate metric from the score; see evidenceCoverageBasis for what it counts." },
      { path: "evidenceCoverageBasis", type: "string", nullable: true, description: "published_criteria_weight, job_criteria_weight or criteria_with_quotes." },
      { path: "recommendation", type: "string", nullable: false, description: "Hiring recommendation" },
      { path: "evaluationId", type: "string", nullable: true, description: "ID of the saved evaluation" },
    ],
    examples: [
      {
        description: "Evaluate applicant fit using AI",
        input: {},
      },
    ],
  },
  ui: {
    group: "Candidate",
    icon: "magic-wand",
    config: [],
  },
  summarize: () => "Score candidate with AI",
  async run(input, ctx) {
    const { effectiveTarget } = await import("../support/runtime");
    const { evaluateApplicationForWorkflow } = await import("@/features/applications/auto-score");
    const target = effectiveTarget(ctx);
    const applicationId = input.applicationId ?? target.applicationId;
    if (!applicationId) {
      return { success: false, error: "No application in trigger payload or target." };
    }

    const evaluation = await evaluateApplicationForWorkflow({
      workspaceId: ctx.workspaceId,
      applicationId,
      actorUserId: ctx.actorUserId,
      database: ctx.database,
      runId: ctx.runId,
    });

    if (!evaluation.success) {
      return {
        success: false,
        error: evaluation.error ?? "Failed to score candidate with AI.",
      };
    }

    return {
      success: true,
      data: {
        applicationId,
        score: evaluation.score ?? null,
        evidenceCoverage: evaluation.evidenceCoverage ?? null,
        evidenceCoverageBasis: evaluation.evidenceCoverageBasis ?? null,
        recommendation: evaluation.recommendation ?? "neutral",
        evaluationId: evaluation.evaluationId,
      },
    };
  },
});
