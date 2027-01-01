import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const requestDocumentsWorkflowSchema = z.object({
  applicationId: z.string().min(1).optional(),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(160),
        instructions: z.string().trim().max(2000).optional(),
      }),
    )
    .min(1)
    .max(20),
  dueAt: z.iso.datetime().nullable().optional(),
});

export default defineAction<z.infer<typeof requestDocumentsWorkflowSchema>>({
  id: "request_documents",
  version: 1,
  label: "Request documents",
  schema: requestDocumentsWorkflowSchema,
  output: z.object({
        applicationId: id,
        candidateId: id,
        packageId: id,
        primaryRequestId: id.nullable(),
        requestIds: z.array(id),
        reused: z.boolean(),
      }).passthrough(),
  permission: "documents:manage",
  category: "documents",
  effect: "internal_write",
  candidateVisible: true,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "candidateId", "packageId", "primaryRequestId", "requestIds", "reused"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1", candidateId: "sim-candidate-1", packageId: "sim-package-00000000-0000-4000-8000-000000000001", primaryRequestId: "sim-request-1", requestIds: ["sim-request-1"], reused: false },
  },
  manifest: {
    label: "Request documents",
    description: "Request document uploads or signing tasks from the candidate portal.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "applicationId",
        type: "string",
        required: false,
        description: "Application ID. Inferred from trigger if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "items",
        type: "array",
        required: true,
        description: "List of document template items or requirements to request.",
        supportsBinding: false,
        resourceType: "document_template",
      },
      {
        name: "instructions",
        type: "string",
        required: false,
        description: "Custom instructions for the candidate in the portal.",
        format: "template_string",
        maxLength: 2000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "packageId", type: "string", nullable: false, description: "Created document package ID" },
      { path: "primaryRequestId", type: "string", nullable: true, description: "First document request ID" },
      { path: "requestIds", type: "array", nullable: false, description: "All document request IDs" },
      { path: "reused", type: "boolean", nullable: false, description: "Whether an existing package was reused" },
    ],
    examples: [
      {
        description: "Request background check and ID verification",
        input: {
          items: {
            kind: "literal",
            value: [{ title: "Identity Document", type: "upload" }],
          },
        },
      },
    ],
  },
  ui: {
    group: "Documents",
    icon: "key",
    config: [
      { key: "items", kind: "document-list", required: true },
      { key: "dueAt", kind: "datetime" },
    ],
    bindings: [
      { path: "primaryRequestId", labelKey: "bindings.outputs.uploadedRequestId", example: "req_123" },
      { path: "packageId", labelKey: "bindings.outputs.documentPackageId", example: "pkg_123" },
    ],
  },
  publish: { requires: ["application", "candidate"] },
  summarize: (input) => `Request ${input.items.length} document${input.items.length === 1 ? "" : "s"}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { createDocumentRequestsForWorkflow } = await import("@/features/documents/requests-service");
    const target = effectiveTarget(ctx);
    const applicationId = target.applicationId;
    if (!applicationId) return { success: false, error: "No application in trigger payload." };
    const { values } = await loadTemplateValues(ctx, target);
    const items = input.items.map((item) => ({
      ...item,
      title: interpolateTemplate(item.title, values),
      instructions: item.instructions === undefined ? undefined : interpolateTemplate(item.instructions, values),
    }));

    const result = await createDocumentRequestsForWorkflow({
      database: ctx.database,
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorUserId,
      applicationId,
      items,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      effectKey: ctx.effectKey,
    });
    if (!result.ok) return { success: false, error: result.error, errorCode: "DOCUMENT_REQUEST_FAILED" };
    return {
      success: true,
      data: {
        applicationId: result.applicationId,
        candidateId: result.candidateId,
        packageId: result.packageId,
        primaryRequestId: result.requestIds[0] ?? null,
        requestIds: result.requestIds,
        reused: result.reused,
      },
    };
  },
});
