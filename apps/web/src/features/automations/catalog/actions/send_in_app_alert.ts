import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const sendInAppAlertSchema = z.object({
  recipientUserId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().max(2000).optional(),
  // Templates are resolved inside the tenant before this value is used. The
  // resolved value is checked again in the handler so a template cannot turn
  // an internal alert into an external redirect.
  href: z.string().trim().refine((value) => value === "" || value.startsWith("/") || value.includes("{{"), {
    message: "Alert links must be internal Harly paths or workflow templates.",
  }).optional(),
});

export default defineAction<z.infer<typeof sendInAppAlertSchema>>({
  id: "send_in_app_alert",
  version: 1,
  label: "Create in-app alert",
  schema: sendInAppAlertSchema,
  output: z.object({ recipientUserId: id, notified: z.literal(true) }).passthrough(),
  permission: "collab:write",
  category: "messaging",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["recipientUserId", "notified"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { recipientUserId: "sim-user-1", notified: true },
  },
  manifest: {
    label: "Send in-app notification",
    description: "Send an internal inbox notification to a specific team member.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "recipientUserId",
        type: "string",
        required: true,
        description: "Workspace member user ID to notify.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "member",
      },
      {
        name: "title",
        type: "string",
        required: true,
        description: "Notification title.",
        maxLength: 120,
        supportsBinding: true,
      },
      {
        name: "body",
        type: "string",
        required: true,
        description: "Notification body text.",
        format: "template_string",
        maxLength: 1000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "recipientUserId", type: "string", nullable: false, description: "Recipient member ID" },
      { path: "notified", type: "boolean", nullable: false, description: "Whether notification was sent" },
    ],
    examples: [
      {
        description: "Alert hiring manager of pending approval",
        input: {
          recipientUserId: { kind: "literal", value: "user-uuid" },
          title: { kind: "literal", value: "Candidate Ready for Decision" },
          body: { kind: "literal", value: "All interview scorecards are submitted for {{candidate.name}}." },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "envelope",
    config: [
      { key: "recipientUserId", kind: "owner" },
      { key: "title", kind: "text", required: true, maxLength: 160, placeholder: true },
      { key: "body", kind: "textarea", maxLength: 2000, placeholder: true },
      { key: "href", kind: "text", placeholder: "/dashboard/candidates/..." },
    ],
    bindings: [
      { path: "recipientUserId", labelKey: "bindings.outputs.recipientUserId", example: "usr_123" },
      { path: "notified", labelKey: "bindings.outputs.notified", example: "true" },
    ],
  },
  summarize: (input) => `Alert: ${input.title}`,
  async run(input, ctx) {
    const { db, member: workspaceMembers } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { candidateMentionRecipients } = await import("@/features/candidates/mention-visibility");
    const { notify } = await import("@/features/comms/notify");
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const { values } = await loadTemplateValues(ctx, target);
    const recipientUserId = input.recipientUserId ?? ctx.actorUserId;
    const [recipient] = await database
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(
        eq(workspaceMembers.organizationId, ctx.workspaceId),
        eq(workspaceMembers.userId, recipientUserId),
      ))
      .limit(1);
    if (!recipient) {
      return { success: false, error: "Alert recipient is not a member of this workspace.", errorCode: "ALERT_RECIPIENT_NOT_FOUND" };
    }
    // The text can carry the candidate's data, so the recipient must be able to
    // open that candidate themselves (permission and role scope).
    if (target.candidateId) {
      const allowed = await candidateMentionRecipients(database, {
        workspaceId: ctx.workspaceId,
        candidateId: target.candidateId,
        userIds: [recipient.userId],
      });
      if (!allowed.has(recipient.userId)) {
        return { success: false, error: "Alert recipient cannot access this candidate.", errorCode: "ALERT_RECIPIENT_NO_ACCESS" };
      }
    }

    const href = input.href ? interpolateTemplate(input.href, values) : undefined;
    if (href && !href.startsWith("/")) {
      return { success: false, error: "Alert links must resolve to an internal Harly path.", errorCode: "ALERT_INVALID_HREF" };
    }

    const { team } = await notify(
      {
        workspaceId: ctx.workspaceId,
        // A workflow may alert the person it runs as, so nobody is left out as the actor.
        actorUserId: null,
        actorId: ctx.actorUserId,
        surface: "automation",
        event: {
          kind: "team",
          type: "automation.alert",
          candidateId: target.candidateId ?? undefined,
          recipients: [recipient.userId],
        },
        notificationType: "workflow.alert",
        title: interpolateTemplate(input.title, values),
        body: input.body === undefined ? undefined : interpolateTemplate(input.body, values),
        href,
        metadata: { source: "workflow", runId: ctx.runId },
        dedupeKey: ctx.effectKey ?? randomUUID(),
      },
      database,
    );
    return { success: true, data: { recipientUserId: recipient.userId, notified: team.length > 0 } };
  },
});
