import { z } from "zod";

import { defineAction } from "../define";
import { emptyToUndef, id } from "../support/schemas";

const sendSchedulingLinkSchema = z.object({
  templateId: z.string().trim().min(1, "Choose the interview type to send."),
  applicationId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
});

export default defineAction<z.infer<typeof sendSchedulingLinkSchema>>({
  id: "send_scheduling_link",
  version: 1,
  label: "Send scheduling link",
  schema: sendSchedulingLinkSchema,
  output: z
    .object({ applicationId: id, invitationId: id.nullable(), created: z.boolean(), skipped: z.string().optional() })
    .passthrough(),
  permission: "interviews:manage",
  category: "interviews",
  effect: "external_write",
  candidateVisible: true,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "invitationId", "created", "skipped"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1", invitationId: "sim-invitation-1", created: true },
  },
  mergedOutput: { applicationId: "", invitationId: null, created: false, skipped: "candidate_merged" },
  manifest: {
    label: "Send scheduling link",
    description:
      "Invite the candidate to book an interview of one interview type, with Harly's own booking page. An open invitation for the same type is not sent twice.",
    targetPolicy: "trigger_or_override",
    inputs: [
      { name: "templateId", type: "string", required: true, description: "Interview type ID.", format: "uuid", supportsBinding: false },
      { name: "applicationId", type: "string", required: false, description: "Application ID. Inferred from trigger if omitted.", format: "uuid", supportsBinding: true },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Application" },
      { path: "invitationId", type: "string", nullable: true, description: "Open or new invitation" },
      { path: "created", type: "boolean", nullable: false, description: "Whether this step created it" },
      { path: "skipped", type: "string", nullable: true, description: "Why no link was sent" },
    ],
    examples: [
      { description: "Invite to a screening call", input: { templateId: { kind: "literal", value: "interview-type-uuid" } } },
    ],
  },
  ui: {
    group: "Meetings",
    icon: "calendar",
    config: [{ key: "templateId", kind: "interview-type", required: true }],
    bindings: [{ path: "invitationId", labelKey: "bindings.outputs.invitationId", example: "inv_123" }],
  },
  publish: { requiresUnlessBound: { applicationId: "application" } },
  summarize: () => "Send a scheduling link",
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget } = await import("../support/runtime");
    const { candidateGone, idForEffect, loadApplication } = await import("../support/subject");
    const { createInvitation } = await import("@/features/scheduling/invitations");
    const { SchedulingError } = await import("@/features/scheduling/access");
    const database = ctx.database ?? db;

    const applicationId = effectiveTarget(ctx).applicationId;
    const application = applicationId ? await loadApplication(database, ctx.workspaceId, applicationId) : null;
    if (!application) {
      return { success: false, error: "No application to invite.", errorCode: "SCHEDULING_NO_APPLICATION" };
    }
    const skip = (skipped: string) => ({
      success: true,
      data: { applicationId: application.id, invitationId: null, created: false, skipped },
    });
    if (await candidateGone(database, ctx.workspaceId, application.candidateId)) return skip("candidate_unavailable");
    // A held rejection reads as rejected here; the worker has already waited for it.
    if (application.status !== "active" || application.jobStatus === "closed" || application.jobDeletedAt) {
      return skip("application_closed");
    }
    const invitationId = idForEffect(ctx.onceKey ?? ctx.effectKey);
    try {
      const { invitation, created } = await createInvitation(
        { workspaceId: ctx.workspaceId, actorUserId: ctx.actorUserId },
        { applicationId: application.id, templateId: input.templateId },
        { id: invitationId, automationRunId: ctx.runId },
      );
      const own = invitation.id === invitationId;
      return {
        success: true,
        data: {
          applicationId: application.id,
          invitationId: invitation.id,
          created: created || own,
          ...(created || own ? {} : { skipped: "already_invited" }),
        },
      };
    } catch (error) {
      if (!(error instanceof SchedulingError)) throw error;
      if (error.code === "application_closed") return skip("application_closed");
      const failed = (message: string, errorCode: string, category: "configuration" | "authorization") => ({
        success: false,
        error: message,
        errorCode,
        errorDetails: { category, retryAdvice: "fix_configuration" as const },
      });
      if (error.code === "forbidden") {
        return failed("The workflow creator may not manage interviews.", "ACTOR_NOT_AUTHORIZED", "authorization");
      }
      if (error.code === "not_found") {
        return failed("The interview type no longer exists. Choose another one in this step.", "SCHEDULING_TYPE_GONE", "configuration");
      }
      return failed(
        "The interview type names people who are no longer active. Edit the interview type.",
        "SCHEDULING_TYPE_INVALID",
        "configuration",
      );
    }
  },
});
