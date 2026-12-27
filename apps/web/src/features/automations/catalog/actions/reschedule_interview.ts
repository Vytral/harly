import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id, nullableUrl } from "../support/schemas";

const rescheduleInterviewWorkflowSchema = z.object({
  interviewId: z.string().min(1).optional(),
  scheduledAt: z.iso.datetime(),
  durationMins: z.coerce.number().int().min(5).max(480).optional(),
  location: z.string().trim().max(500).nullable().optional(),
});

export default defineAction<z.infer<typeof rescheduleInterviewWorkflowSchema>>({
  id: "reschedule_interview",
  version: 1,
  label: "Reschedule interview",
  schema: rescheduleInterviewWorkflowSchema,
  output: z.object({
        interviewId: id,
        applicationId: id,
        candidateId: id,
        scheduledAt: z.iso.datetime(),
        meetingUrl: nullableUrl,
      }).passthrough(),
  permission: "interviews:manage",
  category: "interviews",
  effect: "external_write",
  candidateVisible: true,
  targetFields: ["interviewId"],
  outputFields: ["interviewId", "applicationId", "candidateId", "scheduledAt", "meetingUrl"],
  integrationRequirements: ["meeting_provider"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { interviewId: "sim-interview-00000000-0000-4000-8000-000000000001", applicationId: "sim-application-1", candidateId: "sim-candidate-1", scheduledAt: "2099-01-01T10:00:00.000Z", meetingUrl: "https://simulated.invalid/interview" },
  },
  manifest: {
    label: "Reschedule interview",
    description: "Update the date and time of an existing interview.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "interviewId",
        type: "string",
        required: true,
        description: "Interview ID to reschedule.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "interview",
      },
      {
        name: "scheduledAt",
        type: "string",
        required: true,
        description: "New ISO 8601 date-time string.",
        format: "iso_datetime",
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "interviewId", type: "string", nullable: false, description: "Interview ID" },
      { path: "scheduledAt", type: "string", nullable: false, description: "New scheduled time" },
      { path: "meetingUrl", type: "string", nullable: true, description: "Updated meeting URL" },
    ],
    examples: [
      {
        description: "Reschedule interview to new slot",
        input: {
          interviewId: { kind: "step_output", stepId: "prev-step", path: "interviewId" },
          scheduledAt: { kind: "literal", value: "2026-10-06T15:00:00Z" },
        },
      },
    ],
  },
  ui: {
    group: "Meetings",
    icon: "magic-wand",
    config: [
      { key: "interviewId", kind: "interview", required: true, placeholder: true },
      { key: "scheduledAt", kind: "datetime", required: true },
      { key: "durationMins", kind: "text", placeholder: "45" },
      { key: "location", kind: "text", placeholder: true },
    ],
    bindings: [
      { path: "interviewId", labelKey: "bindings.outputs.interviewId", example: "int_123" },
      { path: "meetingUrl", labelKey: "bindings.outputs.meetingLink", example: "https://meet.example.com/abc" },
    ],
  },
  publish: { requires: ["interview"] },
  summarize: (input) => `Reschedule interview to ${input.scheduledAt}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues, isRetryableWorkflowError } = await import("../support/runtime");
    const { updateInterviewForApi } = await import("@/features/interviews/service");
    const target = effectiveTarget(ctx);
    const interviewId = target.interviewId;
    if (!interviewId) {
      return { success: false, error: "An interview is required.", errorCode: "INTERVIEW_REQUIRED" };
    }
    const { values } = await loadTemplateValues(ctx, target);
    try {
      const interview = await updateInterviewForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        interviewId,
        workflowEffectId: ctx.effectKey,
        values: {
          scheduledAt: new Date(input.scheduledAt),
          ...(input.durationMins !== undefined ? { durationMins: input.durationMins } : {}),
          ...(input.location !== undefined
            ? { location: input.location === null ? null : interpolateTemplate(input.location, values) }
            : {}),
        },
        strictSideEffects: true,
        database: ctx.database,
      });
      return {
        success: true,
        data: {
          interviewId: interview.id,
          applicationId: interview.applicationId,
          candidateId: interview.candidateId,
          scheduledAt: interview.scheduledAt.toISOString(),
          meetingUrl: interview.meetLink,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Interview could not be rescheduled.",
        errorCode: "INTERVIEW_RESCHEDULE_FAILED",
        retryable: isRetryableWorkflowError(error),
      };
    }
  },
});
