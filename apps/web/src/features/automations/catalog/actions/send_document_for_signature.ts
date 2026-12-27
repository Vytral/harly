import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { emptyToUndef, reachesCandidate, id } from "../support/schemas";

const sendDocumentForSignatureSchema = z.object({
  documentId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  /** Bind to the uploaded document produced by a prior request_documents step. */
  documentRequestId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  recipientEmail: z.email().optional(),
  recipientName: z.string().trim().min(1).max(200).optional(),
  /** Ordered signers. When omitted, the candidate is the sole signer. */
  recipients: z.array(z.object({ email: z.email(), name: z.string().trim().min(1).max(200) })).min(1).max(10).optional(),
  subject: z.string().trim().max(255).optional(),
  message: z.string().trim().max(4000).optional(),
}).refine(
  (input) => Boolean(input.documentId) !== Boolean(input.documentRequestId),
  "Choose a document or bind an uploaded document request, but not both.",
);

export default defineAction<z.infer<typeof sendDocumentForSignatureSchema>>({
  id: "send_document_for_signature",
  version: 1,
  label: "Send document for signature",
  schema: sendDocumentForSignatureSchema,
  output: z.object({
        documentId: id,
        documentRequestId: id.optional(),
        envelopeId: id,
        recipientId: id,
      }).passthrough(),
  permission: "documents:manage",
  category: "documents",
  effect: "external_write",
  candidateVisible: (input, { candidateEmail }) =>
    reachesCandidate(
      input.recipients?.map((recipient) => recipient.email) ?? (input.recipientEmail ? [input.recipientEmail] : []),
      candidateEmail,
    ),
  targetFields: ["applicationId", "candidateId"],
  outputFields: ["documentId", "documentRequestId", "envelopeId", "recipientId"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { documentId: "sim-document-00000000-0000-4000-8000-000000000001", documentRequestId: "sim-request-1", envelopeId: "sim-envelope-1", recipientId: "sim-recipient-1" },
  },
  manifest: {
    label: "Send for e-signature",
    description: "Send a generated PDF document for cryptographic signature via the portal or remote email.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "documentId",
        type: "string",
        required: true,
        description: "Document ID to send for signing.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "document",
      },
      {
        name: "signers",
        type: "array",
        required: true,
        description: "Signer list with email, name, and role.",
        supportsBinding: false,
      },
      {
        name: "subject",
        type: "string",
        required: false,
        description: "Signing request subject line.",
        maxLength: 200,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "documentId", type: "string", nullable: false, description: "Document ID" },
      { path: "documentRequestId", type: "string", nullable: false, description: "Document request tracking ID" },
      { path: "recipientId", type: "string", nullable: false, description: "Primary signer recipient ID" },
    ],
    examples: [
      {
        description: "Send offer letter to candidate for signature",
        input: {
          documentId: { kind: "step_output", stepId: "gen-doc", path: "documentId" },
          signers: {
            kind: "literal",
            value: [{ role: "candidate", email: "candidate@example.com", name: "Candidate Name" }],
          },
        },
      },
    ],
  },
  ui: {
    group: "Documents",
    icon: "pencil",
    config: [
      { key: "documentId", kind: "document" },
      { key: "documentRequestId", kind: "document-request" },
      { key: "recipients", kind: "recipient-list" },
      { key: "subject", kind: "text", maxLength: 255 },
      { key: "message", kind: "textarea", maxLength: 4000 },
    ],
    bindings: [
      { path: "documentId", labelKey: "bindings.outputs.signedDocumentId", example: "doc_123" },
      { path: "envelopeId", labelKey: "bindings.outputs.signatureEnvelopeId", example: "env_123" },
    ],
  },
  publish: { requires: ["application", "candidate"] },
  summarize: () => "Send a document for portal signature",
  async run(input, ctx) {
    const { applications, db, documentAssociations, documentRequests } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { createNativeSigningLink } = await import("@/lib/esign/native/remote");
    const target = effectiveTarget(ctx);
    const { values, candidate } = await loadTemplateValues(ctx, target);
    const recipientEmail = input.recipientEmail ?? candidate?.email;
    const recipientName = input.recipientName ?? ([candidate?.firstName, candidate?.lastName].filter(Boolean).join(" ") || undefined);
    const recipients = input.recipients ?? (recipientEmail && recipientName ? [{ email: recipientEmail, name: recipientName }] : undefined);
    if (!recipients?.length) {
      return { success: false, error: "No candidate recipient found for signature." };
    }

    const database = ctx.database ?? db;
    const applicationId = target.applicationId;
    const candidateId = target.candidateId;
    if (!applicationId || !candidateId) {
      return { success: false, error: "Signature documents must target an application and candidate.", errorCode: "SIGNATURE_TARGET_REQUIRED" };
    }

    const [application] = await database
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(
        eq(applications.workspaceId, ctx.workspaceId),
        eq(applications.id, applicationId),
      ))
      .limit(1);
    if (!application || application.candidateId !== candidateId) {
      return { success: false, error: "The workflow target application does not belong to its candidate.", errorCode: "SIGNATURE_TARGET_MISMATCH" };
    }

    let documentId = input.documentId;
    if (!documentId && input.documentRequestId) {
      const [request] = await database
        .select({
          documentId: documentRequests.documentId,
          status: documentRequests.status,
          applicationId: documentRequests.applicationId,
          candidateId: documentRequests.candidateId,
        })
        .from(documentRequests)
        .where(and(
          eq(documentRequests.workspaceId, ctx.workspaceId),
          eq(documentRequests.id, input.documentRequestId),
        ))
        .limit(1);
      if (!request) return { success: false, error: "Document request not found.", errorCode: "DOCUMENT_REQUEST_NOT_FOUND" };
      if (request.applicationId !== applicationId || request.candidateId !== candidateId) {
        return { success: false, error: "The document request belongs to a different workflow target.", errorCode: "DOCUMENT_TARGET_MISMATCH" };
      }
      if (!request.documentId || !["submitted", "accepted"].includes(request.status)) {
        return { success: false, error: "The requested document has not been uploaded yet or was declined.", errorCode: "DOCUMENT_NOT_READY_FOR_SIGNATURE" };
      }
      documentId = request.documentId;
    }
    if (!documentId) return { success: false, error: "A document is required for signature." };

    // A raw UUID is not enough authorization for a workflow effect. Require
    // the document to be explicitly associated with this application; this
    // covers generated documents and portal uploads without adding a second
    // denormalized ownership relationship to the documents table.
    const [association] = await database
      .select({ id: documentAssociations.id })
      .from(documentAssociations)
      .where(and(
        eq(documentAssociations.workspaceId, ctx.workspaceId),
        eq(documentAssociations.documentId, documentId),
        eq(documentAssociations.targetType, "application"),
        eq(documentAssociations.targetId, applicationId),
      ))
      .limit(1);
    if (!association) {
      return { success: false, error: "The document is not associated with the workflow application.", errorCode: "DOCUMENT_TARGET_MISMATCH" };
    }

    const subject = input.subject === undefined ? undefined : interpolateTemplate(input.subject, values);
    const message = input.message === undefined ? undefined : interpolateTemplate(input.message, values);

    try {
      const result = await createNativeSigningLink({
        database,
        workspaceId: ctx.workspaceId,
        documentId,
        actorId: ctx.actorUserId,
        recipients,
        subject,
        message,
        effectKey: ctx.effectKey,
        automationParentRunId: ctx.runId,
      });
      if (!result.ok) return { success: false, error: result.error, errorCode: "SIGNATURE_INVITATION_FAILED" };
      return {
        success: true,
        data: { documentId, documentRequestId: input.documentRequestId, envelopeId: result.envelopeId, recipientId: result.recipientId },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Signature invitation failed.",
        errorCode: "SIGNATURE_INVITATION_ERROR",
        retryable: true,
      };
    }
  },
});
