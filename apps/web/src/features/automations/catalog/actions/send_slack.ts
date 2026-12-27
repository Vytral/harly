import { z } from "zod";

import type { WebhookEvent } from "@/server/webhooks/events";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { chatMessageSchema } from "../support/schemas";

export default defineAction<z.infer<typeof chatMessageSchema>>({
  id: "send_slack",
  version: 1,
  label: "Send Slack/Discord message",
  schema: chatMessageSchema,
  output: z.object({ provider: z.string().min(1), queued: z.boolean() }).passthrough(),
  permission: "integrations:manage",
  category: "messaging",
  effect: "external_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["provider", "queued"],
  integrationRequirements: ["slack"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { provider: "slack", queued: true },
  },
  manifest: {
    label: "Send Slack message",
    description: "Post a notification message to a Slack channel.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "channel",
        type: "string",
        required: true,
        description: "Slack channel name or ID (e.g. #hiring-alerts).",
        maxLength: 80,
        supportsBinding: true,
      },
      {
        name: "message",
        type: "string",
        required: true,
        description: "Message text. Supports template variables like {{candidate.name}}.",
        format: "template_string",
        maxLength: 3000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "provider", type: "string", nullable: false, description: "Slack provider identifier" },
      { path: "queued", type: "boolean", nullable: false, description: "Whether message was queued in outbox" },
    ],
    examples: [
      {
        description: "Post notification on Slack when candidate reaches final stage",
        input: {
          channel: { kind: "literal", value: "#recruiting" },
          message: { kind: "literal", value: "Candidate {{candidate.firstName}} moved to Final Interview." },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "chat",
    config: [
      { key: "message", kind: "textarea", required: true, maxLength: 2000, placeholder: true },
    ],
    bindings: [
      { path: "provider", labelKey: "bindings.outputs.chatProvider", example: "slack" },
      { path: "queued", labelKey: "bindings.outputs.queued", example: "true" },
    ],
  },
  summarize: (input) => `Send chat: ${input.message.slice(0, 80)}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { sendWorkflowChatMessage, WorkflowChatDeliveryUncertainError } = await import("@/server/notify/dispatch");
    const target = effectiveTarget(ctx);
    const { values } = await loadTemplateValues(ctx, target);
    const message = interpolateTemplate(input.message, values);
    const data = {
      ...ctx.triggerPayload,
      workflowMessage: message,
      eventId: ctx.effectKey,
    };
    try {
      const delivery = await sendWorkflowChatMessage(ctx.workspaceId, ctx.triggerEvent as WebhookEvent, data, { signal: ctx.signal, database: ctx.database });
      return { success: true, data: delivery };
    } catch (error) {
      const { createLogger } = await import("@/lib/logger");
      createLogger("automations").error(error, "[automations] send_slack failed");
      if (error instanceof WorkflowChatDeliveryUncertainError) {
        if (!error.uncertain) {
          return {
            success: false,
            error: error.message,
            errorCode: "chat_delivery_failed",
            retryable: error.retryable,
          };
        }
        return {
          success: false,
          error: error.message,
          errorCode: "chat_delivery_uncertain",
          uncertain: true,
        };
      }
      return { success: false, error: "Chat notification failed.", retryable: true, errorCode: "chat_delivery_failed" };
    }
  },
});
