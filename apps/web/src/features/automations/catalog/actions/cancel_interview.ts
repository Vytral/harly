import { z } from "zod";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const cancelInterviewWorkflowSchema = z.object({
  interviewId: z.string().min(1).optional(),
});

export default defineAction<z.infer<typeof cancelInterviewWorkflowSchema>>({
  id: "cancel_interview",
  version: 1,
  label: "Cancel interview",
  schema: cancelInterviewWorkflowSchema,
  output: z.object({ interviewId: id, applicationId: id, candidateId: id, status: z.string().min(1) }).passthrough(),
  permission: "interviews:manage",
  category: "interviews",
  effect: "external_write",
  candidateVisible: true,
  targetFields: ["interviewId"],
  outputFields: ["interviewId", "applicationId", "candidateId", "status"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { interviewId: "sim-interview-00000000-0000-4000-8000-000000000001", applicationId: "sim-application-1", candidateId: "sim-candidate-1", status: "canceled" },
  },
  manifest: {
    label: "Cancel interview",
    description: "Cancel an upcoming scheduled interview.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "interviewId",
        type: "string",
        required: true,
        description: "Interview ID to cancel.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "interview",
      },
      {
        name: "reason",
        type: "string",
        required: false,
        description: "Reason for cancellation.",
        maxLength: 500,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "interviewId", type: "string", nullable: false, description: "Interview ID" },
      { path: "status", type: "string", nullable: false, description: "Canceled status" },
    ],
    examples: [
      {
        description: "Cancel interview when candidate declines",
        input: {
          interviewId: { kind: "step_output", stepId: "prev-step", path: "interviewId" },
          reason: { kind: "literal", value: "Candidate withdrew application." },
        },
      },
    ],
  },
  ui: {
    group: "Meetings",
    icon: "trash",
    config: [{ key: "interviewId", kind: "interview", required: true, placeholder: true }],
    bindings: [{ path: "interviewId", labelKey: "bindings.outputs.canceledInterviewId", example: "int_123" }],
  },
  publish: { requires: ["interview"] },
  summarize: () => "Cancel interview",
  async run(input, ctx) {
    const { effectiveTarget, isRetryableWorkflowError } = await import("../support/runtime");
    const { setInterviewStatusForApi } = await import("@/features/interviews/service");
    const target = effectiveTarget(ctx);
    const interviewId = target.interviewId;
    if (!interviewId) {
      return { success: false, error: "An interview is required.", errorCode: "INTERVIEW_REQUIRED" };
    }
    try {
      const interview = await setInterviewStatusForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        interviewId,
        status: "canceled",
        workflowEffectId: ctx.effectKey,
        strictSideEffects: true,
        database: ctx.database,
      });
      return {
        success: true,
        data: {
          interviewId: interview.id,
          applicationId: interview.applicationId,
          candidateId: interview.candidateId,
          status: interview.status,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Interview could not be canceled.",
        errorCode: "INTERVIEW_CANCEL_FAILED",
        retryable: isRetryableWorkflowError(error),
      };
    }
  },
});
