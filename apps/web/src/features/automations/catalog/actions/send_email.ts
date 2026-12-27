import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";
import { interpolateTemplate, interpolateTemplateHtml } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { emptyToUndef, reachesCandidate, id } from "../support/schemas";

const sendEmailSchema = z
  .object({
    templateId: z.preprocess(emptyToUndef, z.string().uuid().optional()),
    toEmail: z.preprocess(emptyToUndef, z.string().email().optional()),
    subject: z.preprocess(emptyToUndef, z.string().trim().max(200).optional()),
    body: z.preprocess(emptyToUndef, z.string().trim().max(10000).optional()),
    candidateId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  })
  .refine((data) => Boolean(data.templateId || (data.subject && data.body)), {
    message: "Choose an email template or write a subject and body.",
  });

export default defineAction<z.infer<typeof sendEmailSchema>>({
  id: "send_email",
  version: 1,
  label: "Send email",
  schema: sendEmailSchema,
  output: z.object({ outboxId: id, queued: z.literal(true) }).passthrough(),
  permission: operationPermission("email.send"),
  category: "messaging",
  effect: "external_write",
  candidateVisible: (input, { candidateEmail }) => reachesCandidate(input.toEmail ? [input.toEmail] : [], candidateEmail),
  targetFields: ["candidateId"],
  outputFields: ["outboxId", "queued"],
  integrationRequirements: ["email"],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { outboxId: "sim-outbox-1", queued: true },
  },
  manifest: {
    label: "Send email",
    description: "Send an email to the candidate or custom address using a template or custom body.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "templateId",
        type: "string",
        required: false,
        description: "Email template ID. If omitted, subject and body must be provided.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "email_template",
      },
      {
        name: "toEmail",
        type: "string",
        required: false,
        description: "Override recipient email. Inferred from candidate if omitted.",
        format: "email",
        supportsBinding: true,
      },
      {
        name: "subject",
        type: "string",
        required: false,
        description: "Email subject line (required when not using template).",
        maxLength: 200,
        supportsBinding: true,
      },
      {
        name: "body",
        type: "string",
        required: false,
        description: "Email body in HTML or plain text with template variables.",
        format: "template_string",
        maxLength: 10000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "outboxId", type: "string", nullable: false, description: "Created outbox entry ID" },
      { path: "queued", type: "boolean", nullable: false, description: "Whether email was queued for dispatch" },
    ],
    examples: [
      {
        description: "Send invitation to schedule interview",
        input: {
          templateId: { kind: "literal", value: "email-template-interview-invite" },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "envelope",
    config: [
      { key: "templateId", kind: "email-template" },
      { key: "toEmail", kind: "text", placeholder: true },
      { key: "subject", kind: "text", maxLength: 200, placeholder: true },
      { key: "body", kind: "textarea", maxLength: 10000, placeholder: true },
    ],
    bindings: [{ path: "outboxId", labelKey: "bindings.outputs.queuedEmailId", example: "mail_123" }],
  },
  publish: { requiresUnlessBound: { toEmail: "candidate" } },
  summarize: (input) =>
    input.subject ? `Send email: ${input.subject}` : "Send candidate email",
  async run(input, ctx) {
    const { db, emailTemplates } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues, resolveWorkflowRecipient } = await import("../support/runtime");
    const { enqueueEmailOutbox } = await import("@/lib/email/outbox-processor");
    const { sanitizeTemplateHtml } = await import("@/features/email-templates/template-html.server");
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const candidateId = target.candidateId;
    const { values, candidate, companyName } = await loadTemplateValues(ctx, {
      ...target,
      candidateId,
    });

    const recipient = await resolveWorkflowRecipient(ctx, input.toEmail, candidate?.email);
    if (!recipient.ok) {
      return { success: false, error: recipient.error, errorCode: recipient.errorCode };
    }
    const toEmail = recipient.email;

    let subject = input.subject ?? "";
    let body = input.body ?? "";

    if (input.templateId) {
      const [tmpl] = await database
        .select({
          subject: emailTemplates.subject,
          body: emailTemplates.body,
        })
        .from(emailTemplates)
        .where(
          and(
            eq(emailTemplates.workspaceId, ctx.workspaceId),
            eq(emailTemplates.id, input.templateId),
          ),
        )
        .limit(1);

      if (!tmpl && (!subject || !body)) {
        return { success: false, error: "Referenced email template not found." };
      }
      if (tmpl) {
        if (!subject) subject = tmpl.subject;
        if (!body) body = tmpl.body;
      }
    }

    if (!subject.trim() || !body.trim()) {
      return { success: false, error: "Email subject and body are required." };
    }

    const finalSubject = interpolateTemplate(subject, values);
    // The body is HTML: escape candidate-controlled values, then sanitize the
    // whole result before it is queued.
    const finalBody = sanitizeTemplateHtml(interpolateTemplateHtml(body, values));

    const outboxId = await enqueueEmailOutbox(
      ctx.workspaceId,
      "automation.email",
      {
        to: toEmail,
        subject: finalSubject,
        bodyHtml: finalBody,
        candidateId: candidateId ?? null,
        companyName,
      },
      ctx.effectKey,
      ctx.actorUserId,
      database,
    );
    return { success: true, data: { outboxId, queued: true } };
  },
});
