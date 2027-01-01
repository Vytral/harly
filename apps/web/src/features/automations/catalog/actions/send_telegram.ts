import { z } from "zod";

import type { WebhookEvent } from "@/server/webhooks/events";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { chatMessageSchema } from "../support/schemas";

export default defineAction<z.infer<typeof chatMessageSchema>>({
  id: "send_telegram",
  version: 1,
  label: "Send Telegram message",
  schema: chatMessageSchema,
  output: z.object({ provider: z.string().min(1) }).passthrough(),
  permission: "integrations:manage",
  category: "messaging",
  effect: "external_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["provider"],
  integrationRequirements: ["telegram"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { provider: "telegram" },
  },
  manifest: {
    label: "Send Telegram message",
    description: "Post a notification message to a Telegram chat.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "chatId",
        type: "string",
        required: true,
        description: "Telegram chat ID.",
        maxLength: 80,
        supportsBinding: true,
      },
      {
        name: "message",
        type: "string",
        required: true,
        description: "Message body with template interpolation.",
        format: "template_string",
        maxLength: 3000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "provider", type: "string", nullable: false, description: "Telegram provider identifier" },
    ],
    examples: [
      {
        description: "Send Telegram message on new application",
        input: {
          chatId: { kind: "literal", value: "-10012345678" },
          message: { kind: "literal", value: "New applicant for {{job.title}}!" },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "paper-plane",
    config: [{ key: "message", kind: "textarea", required: true, maxLength: 2000, placeholder: true }],
    bindings: [{ path: "provider", labelKey: "bindings.outputs.chatProvider", example: "telegram" }],
  },
  summarize: (input) => `Send Telegram: ${input.message.slice(0, 80)}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { sendWorkflowTelegramMessage } = await import("@/server/notify/dispatch");
    const target = effectiveTarget(ctx);
    const { values } = await loadTemplateValues(ctx, target);
    const message = interpolateTemplate(input.message, values);
    try {
      const delivery = await sendWorkflowTelegramMessage(ctx.workspaceId, ctx.triggerEvent as WebhookEvent, {
        ...ctx.triggerPayload,
        workflowMessage: message,
      }, { signal: ctx.signal, database: ctx.database });
      return { success: true, data: delivery };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Telegram delivery failed.", errorCode: "telegram_delivery_uncertain", uncertain: true };
    }
  },
});
