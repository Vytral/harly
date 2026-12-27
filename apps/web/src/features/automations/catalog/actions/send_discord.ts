import { z } from "zod";

import type { WebhookEvent } from "@/server/webhooks/events";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { chatMessageSchema } from "../support/schemas";

export default defineAction<z.infer<typeof chatMessageSchema>>({
  id: "send_discord",
  version: 1,
  label: "Send Discord message",
  schema: chatMessageSchema,
  output: z.object({ provider: z.string().min(1) }).passthrough(),
  permission: "integrations:manage",
  category: "messaging",
  effect: "external_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["provider"],
  integrationRequirements: ["discord"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { provider: "discord" },
  },
  manifest: {
    label: "Send Discord message",
    description: "Post a message to a Discord channel.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "channelId",
        type: "string",
        required: true,
        description: "Discord channel ID.",
        maxLength: 80,
        supportsBinding: true,
      },
      {
        name: "message",
        type: "string",
        required: true,
        description: "Message text with template interpolation.",
        format: "template_string",
        maxLength: 2000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "provider", type: "string", nullable: false, description: "Discord provider identifier" },
    ],
    examples: [
      {
        description: "Post Discord notification",
        input: {
          channelId: { kind: "literal", value: "9876543210" },
          message: { kind: "literal", value: "Offer accepted by candidate!" },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "chat",
    config: [{ key: "message", kind: "textarea", required: true, maxLength: 2000, placeholder: true }],
    bindings: [{ path: "provider", labelKey: "bindings.outputs.chatProvider", example: "discord" }],
  },
  summarize: (input) => `Send Discord: ${input.message.slice(0, 80)}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { sendWorkflowDiscordMessage, WorkflowChatDeliveryUncertainError } = await import("@/server/notify/dispatch");
    const target = effectiveTarget(ctx);
    const { values } = await loadTemplateValues(ctx, target);
    const message = interpolateTemplate(input.message, values);
    try {
      const delivery = await sendWorkflowDiscordMessage(ctx.workspaceId, ctx.triggerEvent as WebhookEvent, {
        ...ctx.triggerPayload,
        workflowMessage: message,
        eventId: ctx.effectKey,
      }, { signal: ctx.signal, database: ctx.database });
      return { success: true, data: delivery };
    } catch (error) {
      if (error instanceof WorkflowChatDeliveryUncertainError && !error.uncertain) {
        return {
          success: false,
          error: error.message,
          errorCode: "discord_delivery_failed",
          retryable: error.retryable,
        };
      }
      return { success: false, error: error instanceof Error ? error.message : "Discord delivery failed.", errorCode: "discord_delivery_uncertain", uncertain: true };
    }
  },
});
