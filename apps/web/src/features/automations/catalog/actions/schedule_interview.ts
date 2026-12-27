import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";
import { interpolateTemplate } from "@/features/email-templates/interpolate";
import { INTERVIEW_MODES, INTERVIEW_TYPES } from "@/features/interviews/shared";

import { defineAction } from "../define";
import { id, nullableUrl } from "../support/schemas";

const scheduleInterviewWorkflowSchema = z.object({
  applicationId: z.string().min(1).optional(),
  candidateId: z.string().min(1).optional(),
  interviewerId: z.string().min(1).nullable().optional(),
  type: z.enum(INTERVIEW_TYPES).default("screening"),
  mode: z.enum(INTERVIEW_MODES).default("video"),
  meetingProvider: z.enum(["auto", "google_meet", "zoom", "teams", "jitsi", "external"]).default("auto"),
  scheduledAt: z.iso.datetime(),
  durationMins: z.coerce.number().int().min(5).max(480).default(45),
  title: z.string().trim().max(120).optional(),
  location: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(4000).optional(),
}).superRefine((input, context) => {
  if (input.mode !== "video" && input.meetingProvider !== "auto") {
    context.addIssue({ code: "custom", path: ["meetingProvider"], message: "Choose a video interview to select a meeting provider." });
  }
  if (input.meetingProvider === "external" && !z.url().safeParse(input.location).success) {
    context.addIssue({ code: "custom", path: ["location"], message: "Enter the external meeting URL." });
  }
});

export default defineAction<z.infer<typeof scheduleInterviewWorkflowSchema>>({
  id: "schedule_interview",
  version: 1,
  label: "Schedule interview",
  schema: scheduleInterviewWorkflowSchema,
  output: z.object({
        interviewId: id,
        applicationId: id,
        candidateId: id,
        scheduledAt: z.iso.datetime(),
        meetLink: nullableUrl,
      }).passthrough(),
  permission: operationPermission("interview.schedule"),
  category: "interviews",
  effect: "external_write",
  candidateVisible: true,
  targetFields: ["applicationId", "candidateId", "jobId"],
  outputFields: ["interviewId", "applicationId", "candidateId", "scheduledAt", "meetLink"],
  integrationRequirements: ["meeting_provider"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { interviewId: "sim-interview-00000000-0000-4000-8000-000000000001", applicationId: "sim-application-1", candidateId: "sim-candidate-1", scheduledAt: "2099-01-01T10:00:00.000Z", meetLink: "https://simulated.invalid/interview" },
  },
  manifest: {
    label: "Schedule interview",
    description: "Schedule a video, phone, or in-person interview with calendar and meeting links.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "title",
        type: "string",
        required: true,
        description: "Interview title.",
        maxLength: 120,
        supportsBinding: true,
      },
      {
        name: "scheduledAt",
        type: "string",
        required: true,
        description: "ISO 8601 date-time string.",
        format: "iso_datetime",
        supportsBinding: true,
      },
      {
        name: "durationMins",
        type: "number",
        required: true,
        description: "Interview duration in minutes.",
        supportsBinding: false,
      },
      {
        name: "type",
        type: "string",
        required: true,
        description: "Interview category.",
        enum: ["screening", "technical", "behavioral", "final", "other"],
        supportsBinding: false,
      },
      {
        name: "mode",
        type: "string",
        required: true,
        description: "Meeting mode.",
        enum: ["video", "phone", "in_person"],
        supportsBinding: false,
      },
      {
        name: "interviewerIds",
        type: "array",
        required: false,
        description: "Workspace member IDs conducting the interview.",
        supportsBinding: false,
        resourceType: "member",
      },
    ],
    outputs: [
      { path: "interviewId", type: "string", nullable: false, description: "Created interview ID" },
      { path: "scheduledAt", type: "string", nullable: false, description: "Confirmed interview time" },
      { path: "meetLink", type: "string", nullable: true, description: "Meeting video link (Zoom, Teams, or Jitsi)" },
    ],
    examples: [
      {
        description: "Schedule initial video screen",
        input: {
          title: { kind: "literal", value: "Initial Screening" },
          scheduledAt: { kind: "literal", value: "2026-10-05T14:00:00Z" },
          durationMins: { kind: "literal", value: 30 },
          type: { kind: "literal", value: "screening" },
          mode: { kind: "literal", value: "video" },
        },
      },
    ],
  },
  ui: {
    group: "Meetings",
    icon: "magic-wand",
    config: [
      { key: "type", kind: "select", options: [{ value: "screening" }, { value: "culture_fit" }, { value: "technical" }, { value: "onsite" }, { value: "final" }] },
      { key: "mode", kind: "select", options: [{ value: "video" }, { value: "phone" }, { value: "onsite" }] },
      {
        key: "meetingProvider",
        kind: "select",
        options: [
          { value: "auto" },
          { value: "google_meet" },
          { value: "zoom" },
          { value: "teams" },
          { value: "jitsi" },
          { value: "external" },
        ],
      },
      { key: "scheduledAt", kind: "datetime", required: true },
      { key: "durationMins", kind: "text", placeholder: "45" },
      { key: "interviewerId", kind: "owner" },
      { key: "title", kind: "text", maxLength: 120, placeholder: true },
      { key: "location", kind: "text", placeholder: true },
      { key: "notes", kind: "textarea", maxLength: 4000 },
    ],
    bindings: [
      { path: "interviewId", labelKey: "bindings.outputs.interviewId", example: "int_123" },
      { path: "meetLink", labelKey: "bindings.outputs.meetingLink", example: "https://meet.example.com/abc" },
    ],
  },
  publish: { requires: ["application", "candidate"] },
  summarize: (input) => `Schedule ${input.type.replaceAll("_", " ")} interview`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues, isRetryableWorkflowError } = await import("../support/runtime");
    const { createInterviewForApi } = await import("@/features/interviews/service");
    const target = effectiveTarget(ctx);
    const applicationId = target.applicationId;
    const candidateId = target.candidateId;
    if (!applicationId || !candidateId) {
      return { success: false, error: "An application and candidate are required." };
    }
    const { values } = await loadTemplateValues(ctx, target);
    try {
      const interview = await createInterviewForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        workflowEffectId: ctx.effectKey,
        meetingProvider: input.meetingProvider,
        values: {
          applicationId,
          candidateId,
          interviewerId: input.interviewerId ?? null,
          type: input.type,
          mode: input.mode,
          scheduledAt: new Date(input.scheduledAt),
          durationMins: input.durationMins,
          title: input.title === undefined ? null : interpolateTemplate(input.title, values),
          location: input.location === undefined ? null : interpolateTemplate(input.location, values),
          notes: input.notes === undefined ? null : interpolateTemplate(input.notes, values),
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
          meetLink: interview.meetLink,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Interview could not be scheduled.",
        errorCode: "INTERVIEW_SCHEDULE_FAILED",
        retryable: isRetryableWorkflowError(error),
      };
    }
  },
});
