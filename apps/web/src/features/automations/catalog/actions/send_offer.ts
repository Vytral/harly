import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const sendOfferWorkflowSchema = z.object({ offerId: z.string().min(1) });

export default defineAction<z.infer<typeof sendOfferWorkflowSchema>>({
  id: "send_offer",
  version: 1,
  label: "Send offer",
  schema: sendOfferWorkflowSchema,
  output: z.object({ offerId: id, status: z.string().min(1) }).passthrough(),
  permission: operationPermission("offer.send"),
  category: "offers",
  effect: "external_write",
  candidateVisible: true,
  targetFields: ["offerId"],
  outputFields: ["offerId", "status"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { offerId: "sim-offer-00000000-0000-4000-8000-000000000001", status: "sent" },
  },
  manifest: {
    label: "Send offer",
    description: "Send an approved job offer to the candidate.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "offerId",
        type: "string",
        required: true,
        description: "Offer ID to send.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "offer",
      },
    ],
    outputs: [
      { path: "offerId", type: "string", nullable: false, description: "Offer ID" },
      { path: "status", type: "string", nullable: false, description: "Sent status" },
    ],
    examples: [
      {
        description: "Send drafted offer to candidate",
        input: {
          offerId: { kind: "step_output", stepId: "create-offer-step", path: "offerId" },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "paper-plane",
    config: [{ key: "offerId", kind: "text", required: true, placeholder: true }],
    bindings: [{ path: "offerId", labelKey: "bindings.outputs.sentOfferId", example: "offer_123" }],
  },
  summarize: () => "Send offer to candidate",
  async run(_input, ctx) {
    const { effectiveTarget } = await import("../support/runtime");
    const { sendOfferForApi } = await import("@/features/offers/service");
    const offerId = effectiveTarget(ctx).offerId;
    if (!offerId) {
      return { success: false, error: "An offer is required.", errorCode: "OFFER_REQUIRED" };
    }
    try {
      const offer = await sendOfferForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        offerId,
        workflowEffectId: ctx.effectKey,
        database: ctx.database,
      });
      return { success: true, data: { offerId: offer.id, status: offer.status } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Offer could not be sent.", retryable: true, errorCode: "OFFER_SEND_FAILED" };
    }
  },
});
