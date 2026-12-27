import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { WorkflowDocumentTemplateSnapshot } from "@/features/document-templates/shared";
import type { WorkflowDocumentAttachment } from "@/features/documents/workflow-generation";
import { findUnknownVariables, interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const generateDocumentWorkflowSchema = z.object({
  applicationId: z.string().min(1).optional(),
  templateId: z.string().min(1).optional(),
  templateSnapshot: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    title: z.string().trim().min(1).max(255),
    body: z.string().trim().min(1).max(50_000),
    format: z.enum(["plain_text", "rich_text"]),
  }).optional(),
  title: z.string().trim().min(1).max(255).optional(),
  body: z.string().trim().min(1).max(50_000).optional(),
  attachments: z.array(z.object({
    documentId: z.string().min(1),
    name: z.string().trim().min(1).max(255),
    checksum: z.string().regex(/^[a-f0-9]{64}$/i),
  })).max(10).optional(),
}).refine(
  (input) => Boolean(input.templateId || input.templateSnapshot || (input.title && input.body)),
  "Choose a reusable document template or provide a title and content.",
).refine(
  (input) => !input.templateId || !input.templateSnapshot || input.templateId === input.templateSnapshot.id,
  "The document template snapshot does not match its template id.",
);

export default defineAction<z.infer<typeof generateDocumentWorkflowSchema>>({
  id: "generate_document",
  version: 1,
  label: "Generate document",
  schema: generateDocumentWorkflowSchema,
  output: z.object({
        documentId: id,
        documentVersionId: id,
        applicationId: id,
        candidateId: id,
        reused: z.boolean(),
      }).passthrough(),
  permission: "documents:manage",
  category: "documents",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId"],
  outputFields: ["documentId", "documentVersionId", "applicationId", "candidateId", "reused"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { documentId: "sim-document-00000000-0000-4000-8000-000000000001", documentVersionId: "sim-document-version-1", applicationId: "sim-application-1", candidateId: "sim-candidate-1", reused: false },
  },
  manifest: {
    label: "Generate document",
    description: "Generate a personalized PDF document from an approved document template.",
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
        name: "templateId",
        type: "string",
        required: true,
        description: "Workflow document template ID to generate from.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "document_template",
      },
      {
        name: "documentTitle",
        type: "string",
        required: false,
        description: "Generated document title.",
        maxLength: 120,
        supportsBinding: true,
      },
      {
        name: "variables",
        type: "object",
        required: false,
        description: "Template variable overrides.",
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "documentId", type: "string", nullable: false, description: "Generated document ID" },
      { path: "documentVersionId", type: "string", nullable: false, description: "Initial document version ID" },
      { path: "reused", type: "boolean", nullable: false, description: "Whether an existing generated document was reused" },
    ],
    examples: [
      {
        description: "Generate non-disclosure agreement",
        input: {
          templateId: { kind: "literal", value: "nda-template-uuid" },
          documentTitle: { kind: "literal", value: "Mutual NDA" },
        },
      },
    ],
  },
  ui: {
    group: "Documents",
    icon: "key",
    config: [
      { key: "templateId", kind: "document-template" },
      { key: "title", kind: "text", maxLength: 255, placeholder: true },
      {
        key: "body",
        kind: "textarea",
        maxLength: 50_000,
        placeholder: true,
      },
      { key: "attachments", kind: "document-attachments" },
    ],
    bindings: [
      { path: "documentId", labelKey: "bindings.outputs.generatedDocumentId", example: "doc_123" },
      { path: "documentVersionId", labelKey: "bindings.outputs.documentVersionId", example: "ver_123" },
    ],
  },
  publish: { requires: ["application", "candidate"] },
  summarize: (input) => `Generate document: ${input.templateSnapshot?.name ?? input.title ?? "document"}`,
  async run(input, ctx) {
    const { db, workflowDocumentTemplates } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { generateDocumentForWorkflow } = await import("@/features/documents/workflow-generation");
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const applicationId = target.applicationId;
    if (!applicationId) return { success: false, error: "No application in trigger payload.", errorCode: "APPLICATION_REQUIRED" };

    const { values } = await loadTemplateValues(ctx, target);
    let source: Pick<WorkflowDocumentTemplateSnapshot, "title" | "body"> | null = input.templateSnapshot ?? null;
    if (!source && input.templateId) {
      const [template] = await database
        .select({ title: workflowDocumentTemplates.title, body: workflowDocumentTemplates.body })
        .from(workflowDocumentTemplates)
        .where(and(
          eq(workflowDocumentTemplates.workspaceId, ctx.workspaceId),
          eq(workflowDocumentTemplates.id, input.templateId),
        ))
        .limit(1);
      if (!template) return { success: false, error: "Document template not found.", errorCode: "DOCUMENT_TEMPLATE_NOT_FOUND" };
      source = template;
    }
    const title = source?.title ?? input.title;
    const body = source?.body ?? input.body;
    if (!title || !body) return { success: false, error: "A document template or title and content are required.", errorCode: "DOCUMENT_CONTENT_REQUIRED" };
    const unknown = findUnknownVariables(`${title}\n${body}`);
    if (unknown.length > 0) {
      return {
        success: false,
        error: `Unknown document variable${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
        errorCode: "UNKNOWN_DOCUMENT_VARIABLE",
      };
    }

    const result = await generateDocumentForWorkflow({
      database,
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorUserId,
      applicationId,
      title: interpolateTemplate(title, values),
      body: interpolateTemplate(body, values),
      attachments: input.attachments as WorkflowDocumentAttachment[] | undefined,
      effectKey: ctx.effectKey,
    });
    if (!result.ok) return { success: false, error: result.error, errorCode: "DOCUMENT_GENERATION_FAILED" };
    return {
      success: true,
      data: {
        documentId: result.documentId,
        documentVersionId: result.documentVersionId,
        applicationId: result.applicationId,
        candidateId: result.candidateId,
        reused: result.reused,
      },
    };
  },
});
