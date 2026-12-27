import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";
import { escapeHtml, interpolateTemplate, interpolateTemplateHtml } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { emptyToUndef, reachesCandidate, id } from "../support/schemas";

const sendBookingLinkSchema = z.object({
  toEmail: z.preprocess(emptyToUndef, z.string().email().optional()),
  subject: z.preprocess(emptyToUndef, z.string().trim().max(200).optional()),
  body: z.preprocess(emptyToUndef, z.string().trim().max(10000).optional()),
  candidateId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
});

export default defineAction<z.infer<typeof sendBookingLinkSchema>>({
  id: "send_booking_link",
  version: 1,
  label: "Send booking link",
  schema: sendBookingLinkSchema,
  output: z.object({ outboxId: id, bookingUrl: z.string().url(), queued: z.literal(true) }).passthrough(),
  permission: operationPermission("email.send"),
  category: "messaging",
  effect: "external_write",
  candidateVisible: (input, { candidateEmail }) => reachesCandidate(input.toEmail ? [input.toEmail] : [], candidateEmail),
  targetFields: ["candidateId", "applicationId"],
  outputFields: ["outboxId", "bookingUrl", "queued"],
  integrationRequirements: ["cal"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { outboxId: "sim-outbox-1", bookingUrl: "https://simulated.invalid/booking", queued: true },
  },
  manifest: {
    label: "Send Cal.com booking link",
    description: "Generate and email a personal Cal.com scheduling link to the candidate.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "eventTypeId",
        type: "string",
        required: true,
        description: "Cal.com event type slug or ID.",
        maxLength: 100,
        supportsBinding: true,
        resourceType: "cal_event_type",
      },
      {
        name: "candidateId",
        type: "string",
        required: false,
        description: "Candidate ID. Inferred from trigger if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "applicationId",
        type: "string",
        required: false,
        description: "Application ID. Inferred from trigger if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "outboxId", type: "string", nullable: false, description: "Email outbox entry ID" },
      { path: "bookingUrl", type: "string", nullable: false, description: "Generated Cal.com booking URL" },
      { path: "queued", type: "boolean", nullable: false, description: "Whether email was queued" },
    ],
    examples: [
      {
        description: "Send screening booking link",
        input: {
          eventTypeId: { kind: "literal", value: "screening-30min" },
        },
      },
    ],
  },
  ui: {
    group: "Meetings",
    icon: "calendar",
    config: [
      { key: "toEmail", kind: "text", placeholder: true },
      { key: "subject", kind: "text", maxLength: 200, placeholder: true },
      { key: "body", kind: "textarea", maxLength: 10000, placeholder: true },
    ],
    bindings: [
      { path: "outboxId", labelKey: "bindings.outputs.queuedEmailId", example: "mail_123" },
      { path: "bookingUrl", labelKey: "bindings.outputs.bookingUrl", example: "https://cal.example.com/book" },
    ],
  },
  publish: { requiresUnlessBound: { toEmail: "candidate" } },
  summarize: () => "Send a self-scheduling link",
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues, resolveWorkflowRecipient } = await import("../support/runtime");
    const { getWorkspaceCalStatus } = await import("@/lib/cal/config");
    const { buildCalBookingLink } = await import("@/lib/cal/link");
    const { enqueueEmailOutbox } = await import("@/lib/email/outbox-processor");
    const { sanitizeTemplateHtml } = await import("@/features/email-templates/template-html.server");
    const database = ctx.database ?? db;
    const status = await getWorkspaceCalStatus(ctx.workspaceId, database);
    if (!status.enabled || !status.bookingUrl) {
      return {
        success: false,
        error: "Cal.com is not configured. Add and enable a booking URL in Settings → Integrations.",
        errorCode: "CAL_NOT_CONFIGURED",
      };
    }
    let configuredBookingUrl: URL;
    try {
      configuredBookingUrl = new URL(status.bookingUrl);
    } catch {
      return { success: false, error: "The configured Cal.com booking URL is invalid.", errorCode: "CAL_INVALID_BOOKING_URL" };
    }
    if (configuredBookingUrl.protocol !== "https:") {
      return { success: false, error: "The Cal.com booking URL must use HTTPS.", errorCode: "CAL_INSECURE_BOOKING_URL" };
    }

    const target = effectiveTarget(ctx);
    const candidateId = target.candidateId;
    const { values, candidate, companyName } = await loadTemplateValues(ctx, { ...target, candidateId });
    const recipient = await resolveWorkflowRecipient(ctx, input.toEmail, candidate?.email);
    if (!recipient.ok) {
      return { success: false, error: recipient.error, errorCode: recipient.errorCode };
    }
    const toEmail = recipient.email;

    const name = [candidate?.firstName, candidate?.lastName].filter(Boolean).join(" ") || null;
    const bookingUrl = buildCalBookingLink({
      bookingUrl: status.bookingUrl,
      name,
      email: toEmail,
      metadata: {
        workspaceId: ctx.workspaceId,
        candidateId: candidateId ?? "",
        applicationId: target.applicationId ?? "",
      },
    });
    const subject = interpolateTemplate(input.subject ?? "Choose a time to meet with {{company_name}}", values);
    const message = interpolateTemplateHtml(input.body ?? "Pick a time that works for you: {{booking_link}}", {
      ...values,
      booking_link: bookingUrl,
    });
    const bodyHtml = sanitizeTemplateHtml(
      `${message}<br/><br/><a href="${escapeHtml(bookingUrl)}">Choose a time</a>`,
    );
    const outboxId = await enqueueEmailOutbox(
      ctx.workspaceId,
      "automation.email",
      { to: toEmail, subject, bodyHtml, candidateId: candidateId ?? null, companyName },
      ctx.effectKey,
      ctx.actorUserId,
      database,
    );
    return { success: true, data: { outboxId, bookingUrl, queued: true } };
  },
});
