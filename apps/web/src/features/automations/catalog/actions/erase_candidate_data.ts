import { eq } from "drizzle-orm";
import { z } from "zod";

import { defineAction } from "../define";
import { eraseExecutionMode } from "../../erase-policy";
import { id } from "../support/schemas";

const eraseCandidateDataSchema = z.object({
  /** Explicit candidate target; otherwise inferred from the trigger. */
  candidateId: z.string().uuid().optional(),
  /**
   * require_approval (default): every path to this action must include an
   * approval node. automatic: allowed only when workspace data retention is
   * enabled (settings) — retention would purge the data eventually anyway.
   */
  executionMode: z.enum(["require_approval", "automatic"]).optional(),
}).passthrough();

export default defineAction<z.infer<typeof eraseCandidateDataSchema>>({
  id: "erase_candidate_data",
  version: 1,
  label: "Queue candidate data erasure",
  schema: eraseCandidateDataSchema,
  output: z.object({
        candidateId: id,
        deletionJobId: id,
        queued: z.boolean(),
        status: z.string().min(1),
      }).passthrough(),
  permission: "candidates:delete",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: true,
  targetFields: ["candidateId"],
  outputFields: ["candidateId", "deletionJobId", "queued", "status"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success", "legal_hold", "candidate_not_found"],
    fixture: { candidateId: "sim-candidate-00000000-0000-4000-8000-000000000001",
        deletionJobId: "sim-deletion-00000000-0000-4000-8000-000000000001",
        queued: true,
        status: "pending" },
  },
  manifest: {
    label: "Erase candidate data",
    description: "Remove a candidate from normal views and queue durable erasure of related ATS and stored data. Default executionMode require_approval (approval on every path). automatic is allowed only when workspace data retention is enabled.",
    targetPolicy: "trigger_or_override",
    inputs: [
      {
        name: "candidateId",
        type: "string",
        required: false,
        description: "Candidate ID. Inferred from the trigger event when omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "executionMode",
        type: "string",
        required: false,
        description: "require_approval (default) or automatic (only with workspace data retention enabled).",
        supportsBinding: false,
      },
    ],
    outputs: [
      { path: "candidateId", type: "string", nullable: false, description: "Candidate being erased" },
      { path: "deletionJobId", type: "string", nullable: false, description: "Durable erasure job ID" },
      { path: "queued", type: "boolean", nullable: false, description: "Whether the worker still has erasure work to complete" },
      { path: "status", type: "string", nullable: false, description: "Durable erasure job status" },
    ],
    examples: [
      {
        description: "Queue complete erasure after a rejection email",
        input: {},
      },
    ],
  },
  ui: {
    group: "Candidate",
    icon: "trash",
    config: [],
  },
  publish: { requires: ["candidate"] },
  rejects: true,
  summarize: () => "Queue complete candidate data erasure",
  async run(input, ctx) {
    const { db, workspaceSettings } = await import("@harly/db");
    const { effectiveTarget } = await import("../support/runtime");
    const { queueCandidateErasureForWorkflow } = await import("@/features/candidates/deletion-jobs");
    const target = effectiveTarget(ctx);
    const candidateId = input.candidateId ?? target.candidateId;
    if (!candidateId) {
      return {
        success: false,
        error: "No candidate in trigger payload or target.",
        errorCode: "CANDIDATE_REQUIRED",
      };
    }

    const mode = eraseExecutionMode({
      executionMode:
        input.executionMode === undefined
          ? { kind: "literal", value: "require_approval" }
          : { kind: "literal", value: input.executionMode },
    });
    if (mode === "automatic") {
      const database = ctx.database ?? db;
      const [settings] = await database
        .select({
          dataRetentionEnabled: workspaceSettings.dataRetentionEnabled,
        })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, ctx.workspaceId))
        .limit(1);
      if (!settings?.dataRetentionEnabled) {
        return {
          success: false,
          error:
            "Automatic candidate erasure requires workspace data retention to be enabled in settings.",
          errorCode: "RETENTION_REQUIRED_FOR_AUTOMATIC_ERASE",
          errorDetails: {
            category: "policy",
            retryAdvice: "never",
          },
        };
      }
    }

    const job = await queueCandidateErasureForWorkflow({
      workspaceId: ctx.workspaceId,
      candidateId,
      requestedBy: ctx.actorUserId,
      database: ctx.database,
    });
    if (!job) {
      return {
        success: false,
        error: "Candidate not found in this workspace.",
        errorCode: "CANDIDATE_NOT_FOUND",
        errorDetails: { category: "not_found", retryAdvice: "never" },
      };
    }

    return {
      success: true,
      data: {
        candidateId,
        deletionJobId: job.id,
        queued: job.status !== "completed",
        status: job.status,
      },
    };
  },
});
