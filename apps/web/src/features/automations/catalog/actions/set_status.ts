import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";

import { defineAction } from "../define";
import { rejectionConfigShape, id } from "../support/schemas";

const setStatusSchema = z.object({
  /** Explicit target; otherwise the application from the trigger is used. */
  applicationId: z.string().min(1).optional(),
  status: z.enum(["active", "hired", "rejected", "withdrawn"]),
  ...rejectionConfigShape,
});

export default defineAction<z.infer<typeof setStatusSchema>>({
  id: "set_status",
  version: 1,
  label: "Set status",
  schema: setStatusSchema,
  output: z.object({ applicationId: id, status: z.string().min(1) }).passthrough(),
  permission: operationPermission("application.hire"),
  category: "candidate",
  effect: "internal_write",
  candidateVisible: true,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "status"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1", status: "in_progress" },
  },
  manifest: {
    label: "Set application status",
    description: "Update the status of an application (active, hired, rejected, or withdrawn). Hiring needs an accepted offer (or withoutOfferReason), withdraws the candidate's other applications and closes open offers.",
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
      {
        name: "status",
        type: "string",
        required: true,
        description: "New status for the application.",
        enum: ["active", "hired", "rejected", "withdrawn"],
        supportsBinding: false,
      },
      {
        name: "rejectionReasonCode",
        type: "string",
        required: false,
        description: "Only for status rejected: reason code from the workspace's rejection reasons. Default: other.",
        maxLength: 64,
        supportsBinding: false,
      },
      {
        name: "rejectionNote",
        type: "string",
        required: false,
        description: "Only for status rejected: internal note, never shown to the candidate.",
        maxLength: 2000,
        supportsBinding: true,
      },
      {
        name: "sendEmail",
        type: "boolean",
        required: false,
        description: "For status rejected: email the candidate the rejection (default true). For status active: email the stage update (default false).",
        supportsBinding: false,
      },
      {
        name: "withoutOfferReason",
        type: "string",
        required: false,
        description: "Only for status hired: why the candidate is hired without an accepted offer. Hiring needs an accepted offer; without one and without this reason the step fails.",
        maxLength: 500,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Target application ID" },
      { path: "status", type: "string", nullable: false, description: "Updated status" },
    ],
    examples: [
      {
        description: "Mark candidate application as hired",
        input: { status: { kind: "literal", value: "hired" } },
      },
    ],
  },
  ui: {
    group: "Pipeline",
    icon: "check-circle",
    config: [
      {
        key: "status",
        kind: "select",
        required: true,
        options: [{ value: "active" }, { value: "hired" }, { value: "rejected" }, { value: "withdrawn" }],
      },
      { key: "rejectionReasonCode", kind: "text", maxLength: 64, placeholder: "other" },
      { key: "rejectionNote", kind: "textarea", maxLength: 2000, placeholder: true },
      { key: "sendEmail", kind: "toggle" },
      { key: "withoutOfferReason", kind: "textarea", maxLength: 500, placeholder: true },
    ],
    bindings: [{ path: "status", labelKey: "bindings.outputs.status", example: "hired" }],
  },
  publish: { requires: ["application"] },
  rejects: { input: "status", equals: "rejected" },
  summarize: (input) => `Set status: ${input.status}`,
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget, runTransitionStep } = await import("../support/runtime");
    const { automationTransitionActor } = await import("@/features/applications/transition-actors");
    const { hireApplicationForApi, rejectApplicationForApi, setApplicationStatusForWorkflow } = await import("@/features/applications/service");
    const database = ctx.database ?? db;
    const { applicationId } = effectiveTarget(ctx);
    if (!applicationId) return { success: false, error: "No application in trigger payload." };

    // The core derives the permission from the transition (rejecting needs
    // candidates:reject) and checks the creator's role and job scope.
    const base = {
      workspaceId: ctx.workspaceId,
      applicationId,
      actor: automationTransitionActor({
        database,
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
      }),
      automationRunId: ctx.runId,
      database: ctx.database,
      surface: "automation" as const,
    };
    const result = await runTransitionStep(() => {
      if (input.status === "hired") {
        return hireApplicationForApi({ ...base, withoutOfferReason: input.withoutOfferReason });
      }
      if (input.status === "rejected") {
        return rejectApplicationForApi({
          ...base,
          rejection: {
            reasonCode: input.rejectionReasonCode,
            note: input.rejectionNote,
            sendEmail: input.sendEmail,
          },
        });
      }
      return setApplicationStatusForWorkflow({
        ...base,
        status: input.status,
        sendEmail: input.sendEmail,
        retryOnConflict: true,
      });
    });
    if (!result.success) return result;
    return {
      success: true,
      data: { applicationId: result.data.id, status: result.data.status },
    };
  },
});
