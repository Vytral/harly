"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";
import { z } from "zod";

import {
  activityEvents,
  db,
  documentAssociations,
  documentRequests,
  documentVersions,
  documents,
  notifications,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { canCandidateUpload } from "@/features/documents/requests-shared";
import { verifyUploadedDocument } from "@/features/documents/verify";
import { createLogger } from "@/lib/logger";
import { resumeWorkflowDocumentWaits } from "@/features/automations/runtime/worker";
import {
  reconcileDocumentRequestPackage,
  resolveDocumentRequestStaff,
} from "@/features/documents/requests-service";
import { appendDocumentVersion } from "@/features/documents/versions";
import { rotateNativePortalSigningLink } from "@/lib/esign/native/remote";
import { withNotificationCopy } from "@/features/notifications/copy";

const log = createLogger("portal-document-submit");

export type PortalSubmitResult = { ok: true } | { ok: false; error: string };

const signingViewSchema = z.object({ requestId: z.uuid() });

/**
 * Return a fresh, single-recipient native signing capability from the
 * authenticated candidate portal. The request/document joins are deliberately
 * repeated here instead of trusting a client-supplied document or envelope id.
 */
export async function createDocumentSigningViewAction(input: unknown): Promise<{ ok: true; signingUrl: string; expiresAt: string } | { ok: false; error: string }> {
  const t = await getTranslations("server.portal.documents");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return { ok: false, error: t("sessionExpired") };
  const session = await resolvePortalSession(token);
  if (!session) return { ok: false, error: t("sessionExpired") };
  const parsed = signingViewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidSigningRequest") };

  const [request] = await db
    .select({
      requestId: documentRequests.id,
      applicationId: documentRequests.applicationId,
      documentId: documents.id,
      signatureStatus: documents.signatureStatus,
      signatureProvider: documents.signatureProvider,
      envelopeId: signatureEnvelopes.id,
    })
    .from(documentRequests)
    .innerJoin(documents, eq(documents.id, documentRequests.documentId))
    .innerJoin(signatureEnvelopes, eq(signatureEnvelopes.id, documents.signatureEnvelopeRefId))
    .where(and(
      eq(documentRequests.id, parsed.data.requestId),
      eq(documentRequests.workspaceId, session.workspaceId),
      eq(documentRequests.candidateId, session.candidateId),
      eq(documents.workspaceId, session.workspaceId),
      eq(signatureEnvelopes.workspaceId, session.workspaceId),
    ))
    .limit(1);
  if (!request || !request.documentId || !request.envelopeId) {
    return { ok: false, error: t("signingRequestNotFound") };
  }
  if (request.signatureProvider !== "native" || request.signatureStatus !== "pending") {
    return { ok: false, error: t("notAvailableForSigning") };
  }

  const [recipient] = await db
    .select({ id: signatureRecipients.id })
    .from(signatureRecipients)
    .where(and(
      eq(signatureRecipients.workspaceId, session.workspaceId),
      eq(signatureRecipients.envelopeId, request.envelopeId),
      eq(signatureRecipients.role, "signer"),
      eq(signatureRecipients.status, "sent"),
    ))
    .orderBy(signatureRecipients.routingOrder, signatureRecipients.createdAt)
    .limit(1);
  if (!recipient) return { ok: false, error: t("signingNotReady") };

  const result = await rotateNativePortalSigningLink({
    workspaceId: session.workspaceId,
    recipientId: recipient.id,
  });
  if (!result.ok) return result;
  revalidatePath(`/portal/applications/${request.applicationId}`);
  return { ok: true, signingUrl: result.signingUrl, expiresAt: result.expiresAt.toISOString() };
}

const submitSchema = z.object({
  requestId: z.uuid(),
  originalName: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(200),
  sizeBytes: z.number().int().positive(),
  checksum: z.string().trim().length(64),
  storageKey: z.string().trim().min(1).max(500),
});

/**
 * Candidate uploads a file that fulfills a document request. Auth is the portal
 * session. Flow: validate the request belongs to this candidate + is uploadable,
 * verify the uploaded bytes, adopt the file into the Documents hub (row + version
 * + candidate/application associations), link it to the request, flip status to
 * `submitted`, and notify the recruiter who requested it.
 */
export async function submitDocumentRequestAction(input: {
  requestId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  storageKey: string;
}): Promise<PortalSubmitResult> {
  const t = await getTranslations("server.portal.documents");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return { ok: false, error: t("sessionExpired") };
  const session = await resolvePortalSession(token);
  if (!session) return { ok: false, error: t("sessionExpired") };

  const parsed = submitSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidUpload") };

  const [request] = await db
    .select({
      id: documentRequests.id,
      status: documentRequests.status,
      title: documentRequests.title,
      applicationId: documentRequests.applicationId,
      packageId: documentRequests.packageId,
      documentId: documentRequests.documentId,
      requestedById: documentRequests.requestedById,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.workspaceId, session.workspaceId),
        eq(documentRequests.id, parsed.data.requestId),
        eq(documentRequests.candidateId, session.candidateId),
      ),
    )
    .limit(1);
  if (!request) return { ok: false, error: t("requestNotFound") };
  if (!canCandidateUpload(request.status)) {
    return { ok: false, error: t("cannotUpload") };
  }

  const name = parsed.data.originalName.replace(/[\r\n]/g, "").slice(0, 255);
  const checked = await verifyUploadedDocument({
    workspaceId: session.workspaceId,
    storageKey: parsed.data.storageKey,
    name,
    mimeType: parsed.data.mimeType,
    sizeBytes: parsed.data.sizeBytes,
    checksum: parsed.data.checksum,
  });
  if ("error" in checked) return { ok: false, error: checked.error };

  try {
    await db.transaction(async (tx) => {
      // A re-upload (after a decline, or a second submission) adds a version to
      // the document already linked to the request, so the history stays on one
      // document. A missing, archived or signature-locked document is replaced.
      let documentId: string | null = null;
      let versionNumber = 1;
      if (request.documentId) {
        const [existing] = await tx
          .select({ id: documents.id, status: documents.status, signatureStatus: documents.signatureStatus })
          .from(documents)
          .where(and(eq(documents.id, request.documentId), eq(documents.workspaceId, session.workspaceId)))
          .for("update")
          .limit(1);
        if (existing && existing.status === "active" && !["signed", "pending"].includes(existing.signatureStatus)) {
          documentId = existing.id;
          ({ versionNumber } = await appendDocumentVersion(tx, {
            workspaceId: session.workspaceId,
            documentId: existing.id,
            originalName: name,
            mimeType: parsed.data.mimeType,
            sizeBytes: parsed.data.sizeBytes,
            checksum: checked.checksum,
            storageKey: parsed.data.storageKey,
            uploadedById: request.requestedById ?? null,
          }));
        }
      }
      if (!documentId) {
        const [document] = await tx
          .insert(documents)
          .values({
            workspaceId: session.workspaceId,
            name: request.title.slice(0, 255),
            originalName: name,
            mimeType: parsed.data.mimeType,
            sizeBytes: parsed.data.sizeBytes,
            checksum: checked.checksum,
            storageKey: parsed.data.storageKey,
            // No dashboard user owns a candidate upload; the requester reviews it.
            ownerId: request.requestedById ?? null,
            createdById: request.requestedById ?? null,
          })
          .returning({ id: documents.id });
        if (!document) throw new Error(t("documentNotSaved"));
        documentId = document.id;

        await tx.insert(documentVersions).values({
          workspaceId: session.workspaceId,
          documentId,
          versionNumber,
          storageKey: parsed.data.storageKey,
          sizeBytes: parsed.data.sizeBytes,
          checksum: checked.checksum,
          mimeType: parsed.data.mimeType,
          uploadedById: request.requestedById ?? null,
        });

        await tx.insert(documentAssociations).values([
          {
            workspaceId: session.workspaceId,
            documentId,
            targetType: "candidate",
            targetId: session.candidateId,
            createdById: request.requestedById ?? null,
          },
          {
            workspaceId: session.workspaceId,
            documentId,
            targetType: "application",
            targetId: request.applicationId,
            createdById: request.requestedById ?? null,
          },
        ]);
      }

      // Atomically claim the request: only advance if still uploadable, so a
      // double submit can't overwrite an already-submitted upload.
      const [advanced] = await tx
        .update(documentRequests)
        .set({
          status: "submitted",
          documentId,
          submittedAt: new Date(),
          // Clear any prior review so a re-upload after a decline reopens it.
          reviewedById: null,
          reviewedAt: null,
          reviewNote: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(documentRequests.workspaceId, session.workspaceId),
            eq(documentRequests.id, request.id),
            eq(documentRequests.status, request.status),
          ),
        )
        .returning({ id: documentRequests.id });
      if (!advanced) throw new Error(t("alreadySubmitted"));
      if (request.packageId) await reconcileDocumentRequestPackage(tx, { workspaceId: session.workspaceId, packageId: request.packageId });

      await tx.insert(activityEvents).values({
        workspaceId: session.workspaceId,
        actorId: null,
        entityType: "candidate",
        entityId: session.candidateId,
        type: "document.submitted",
        metadata: {
          requestId: request.id,
          applicationId: request.applicationId,
          documentId,
          versionNumber,
          title: request.title,
        },
      });

      // Tell the requester; when they are gone or no longer a member, the job's
      // hiring team hears about it instead.
      const staff = await resolveDocumentRequestStaff(tx, {
        workspaceId: session.workspaceId,
        applicationId: request.applicationId,
        requestedById: request.requestedById,
      });
      if (staff.length > 0) {
        const candidateName = [session.firstName, session.lastName].filter(Boolean).join(" ") || session.email;
        await tx
          .insert(notifications)
          .values(staff.map((userId) => ({
            workspaceId: session.workspaceId,
            userId,
            actorId: null,
            type: "document.submitted",
            title: "Document submitted",
            body: `${candidateName} uploaded "${request.title}" for review.`,
            href: `/dashboard/candidates/${session.candidateId}`,
            metadata: withNotificationCopy(
              { requestId: request.id, applicationId: request.applicationId },
              { key: "documentSubmitted", values: { candidateName, documentTitle: request.title } },
            ),
            dedupeKey: `doc-request-submit-${request.id}-${documentId}-v${versionNumber}`,
          })))
          .onConflictDoNothing({
            target: [notifications.workspaceId, notifications.userId, notifications.dedupeKey],
          });
      }
    });
  } catch (error) {
    log.error({ error, requestId: request.id }, "submitDocumentRequestAction failed");
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("submitFailed"),
    };
  }

  // The upload transaction is committed before the resolver reads it. The
  // resolver rechecks the complete package under a workflow lease.
  await resumeWorkflowDocumentWaits({
    workspaceId: session.workspaceId,
    resourceId: request.packageId ?? request.applicationId,
  });
  revalidatePath(`/portal/applications/${request.applicationId}`);
  return { ok: true };
}
