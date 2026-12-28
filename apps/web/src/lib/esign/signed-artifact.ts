import "server-only";

import { createHash } from "node:crypto";

import { and, eq, isNull, or } from "drizzle-orm";

import {
  activityEvents,
  candidates,
  db,
  documentAssociations,
  documentVersions,
  documents,
  offers,
  signatureArtifacts,
  signatureEnvelopes,
  signatureEvents,
} from "@harly/db";

import {
  downloadDocusealFile,
  freshEsignContext,
  getDocusealSubmissionUrl,
  getSubmission,
  getSubmissionDocuments,
  type EsignConfigLike,
} from "@/lib/esign/client";
import { createLogger } from "@/lib/logger";
import { RETAINED_NAME } from "@/features/candidates/retention-documents";
import { createDocumentStorageKey } from "@/lib/storage-validation";
import { storage } from "@/lib/storage";

const log = createLogger("esign-signed-artifact");

async function savedDocumentOf(workspaceId: string, signatureEnvelopeId: string) {
  const [artifact] = await db
    .select({ documentId: signatureArtifacts.documentId })
    .from(signatureArtifacts)
    .where(
      and(
        eq(signatureArtifacts.workspaceId, workspaceId),
        eq(signatureArtifacts.envelopeId, signatureEnvelopeId),
        eq(signatureArtifacts.kind, "signed_document"),
      ),
    )
    .limit(1);
  return artifact?.documentId ?? null;
}

async function isAnonymized(candidateId: string) {
  const [candidate] = await db
    .select({ anonymizedAt: candidates.anonymizedAt })
    .from(candidates)
    .where(eq(candidates.id, candidateId));
  return Boolean(candidate?.anonymizedAt);
}

/** Whose request this was, when retention voided it (`closeOpenSignatures`). */
async function retainedCandidateId(workspaceId: string, signatureEnvelopeId: string) {
  const [event] = await db
    .select({ payload: signatureEvents.payload })
    .from(signatureEvents)
    .where(
      and(
        eq(signatureEvents.workspaceId, workspaceId),
        eq(signatureEvents.eventKey, `retention:${signatureEnvelopeId}:voided`),
      ),
    );
  return (event?.payload as { candidateId?: string } | undefined)?.candidateId ?? null;
}

async function removeGeneratedArtifacts(keys: Array<string | null>) {
  await Promise.all(
    keys.filter((key): key is string => Boolean(key)).map(async (key) => {
      try {
        await storage.delete(key);
      } catch (error) {
        log.warn({ error, key }, "signed artifact cleanup failed");
      }
    }),
  );
}

/**
 * Two deliveries of one completion can both get past the "already saved" check.
 * The unique artifact per envelope lets one of them commit; for the other, the
 * document that won is the result. Any other failure is rethrown.
 */
async function signedDocumentSavedConcurrently(
  workspaceId: string,
  signatureEnvelopeId: string,
  error: unknown,
): Promise<string> {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const { code, constraint_name: constraint } = (cause ?? {}) as {
    code?: string;
    constraint_name?: string;
  };
  if (code === "23505" && constraint === "signature_artifacts_envelope_kind_idx") {
    const winner = await savedDocumentOf(workspaceId, signatureEnvelopeId);
    if (winner) return winner;
  }
  throw error;
}

/**
 * Resolve the combined signed PDF URL for a completed submission. Prefer the
 * `combined_document_url` on the submission; fall back to the merged documents
 * endpoint. Also returns the audit log URL when present.
 */
async function resolveSignedUrls(
  ctx: EsignConfigLike,
  submissionId: string,
): Promise<{ combinedUrl: string; auditUrl: string | null }> {
  const submission = await getSubmission(ctx, submissionId);
  let combinedUrl = submission.combined_document_url ?? null;
  const auditUrl = submission.audit_log_url ?? null;
  if (!combinedUrl) {
    const docs = await getSubmissionDocuments(ctx, submissionId, true);
    combinedUrl = docs.documents[0]?.url ?? null;
  }
  if (!combinedUrl) {
    throw new Error("DocuSeal returned no signed document URL.");
  }
  return { combinedUrl, auditUrl };
}

/**
 * Download the completed submission and create one immutable signed artifact in
 * the Documents hub. The submission id makes this idempotent for both webhook
 * retries and reconciliation runs.
 */
export async function persistSignedDocumentForEnvelope(
  workspaceId: string,
  submissionId: string,
  signatureEnvelopeId: string,
  source: "webhook" | "reconciliation" = "webhook",
): Promise<string | null> {
  const [existing] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        or(
          eq(documents.signatureEnvelopeRefId, signatureEnvelopeId),
          and(
            isNull(documents.signatureEnvelopeRefId),
            eq(documents.signatureEnvelopeId, submissionId),
          ),
        ),
        eq(documents.signatureStatus, "signed"),
        eq(documents.originalName, "Offer signed.pdf"),
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const saved = await savedDocumentOf(workspaceId, signatureEnvelopeId);
  if (saved) return saved;

  let [offer] = await db
    .select({
      id: offers.id,
      candidateId: offers.candidateId,
      createdById: offers.createdById,
      title: offers.title,
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.signatureEnvelopeRefId, signatureEnvelopeId),
      ),
    )
    .limit(1);
  if (!offer) {
    [offer] = await db
      .select({
        id: offers.id,
        candidateId: offers.candidateId,
        createdById: offers.createdById,
        title: offers.title,
      })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.esignSubmissionId, submissionId),
        ),
      )
      .limit(1);
  }
  if (!offer) {
    // A replaced or closed request: the offer no longer points at it.
    [offer] = await db
      .select({
        id: offers.id,
        candidateId: offers.candidateId,
        createdById: offers.createdById,
        title: offers.title,
      })
      .from(signatureEnvelopes)
      .innerJoin(offers, eq(offers.id, signatureEnvelopes.offerId))
      .where(and(eq(signatureEnvelopes.workspaceId, workspaceId), eq(signatureEnvelopes.id, signatureEnvelopeId)))
      .limit(1);
  }
  if (!offer) {
    return persistSignedDocumentForDocumentEnvelope(
      workspaceId,
      submissionId,
      signatureEnvelopeId,
      source,
    );
  }

  const ctx = await freshEsignContext(workspaceId);
  if (!ctx) throw new Error("DocuSeal connection is unavailable.");
  const { combinedUrl, auditUrl } = await resolveSignedUrls(ctx, submissionId);
  const bytes = await downloadDocusealFile(ctx, combinedUrl);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const storageKey = createDocumentStorageKey(workspaceId, "Offer signed.pdf");
  await storage.put(storageKey, bytes, "application/pdf");

  let certificateBytes: Buffer | null = null;
  if (auditUrl) {
    try {
      certificateBytes = await downloadDocusealFile(ctx, auditUrl);
    } catch (error) {
      log.warn({ error, submissionId }, "docuseal audit log unavailable");
    }
  }
  const certificateChecksum = certificateBytes
    ? createHash("sha256").update(certificateBytes).digest("hex")
    : null;
  const certificateStorageKey = certificateBytes
    ? createDocumentStorageKey(workspaceId, "Signature certificate.pdf")
    : null;
  if (certificateBytes && certificateStorageKey) {
    try {
      await storage.put(certificateStorageKey, certificateBytes, "application/pdf");
    } catch (error) {
      await removeGeneratedArtifacts([storageKey]);
      throw error;
    }
  }

  const retained = await isAnonymized(offer.candidateId);

  try {
    return await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(documents)
      .values({
        workspaceId,
        name: retained ? RETAINED_NAME : "Offer signed — " + offer.title,
        originalName: retained ? "retained-document.pdf" : "Offer signed.pdf",
        mimeType: "application/pdf",
        sizeBytes: bytes.byteLength,
        checksum,
        storageKey,
        status: "active",
        signatureStatus: "signed",
        signatureProvider: "docuseal",
        signatureEnvelopeId: submissionId,
        signatureEnvelopeRefId: signatureEnvelopeId,
        signatureUrl: retained ? null : getDocusealSubmissionUrl(ctx.baseUrl, submissionId),
        ownerId: offer.createdById,
        createdById: offer.createdById,
      })
      .returning({ id: documents.id });
    if (!created) throw new Error("Signed document could not be saved.");

    const [version] = await tx
      .insert(documentVersions)
      .values({
        workspaceId,
        documentId: created.id,
        versionNumber: 1,
        storageKey,
        sizeBytes: bytes.byteLength,
        checksum,
        uploadedById: offer.createdById,
      })
      .returning({ id: documentVersions.id });
    await tx.insert(signatureArtifacts).values({
      workspaceId,
      envelopeId: signatureEnvelopeId,
      documentId: created.id,
      documentVersionId: version?.id ?? null,
      kind: "signed_document",
      storageKey,
      mimeType: "application/pdf",
      sizeBytes: bytes.byteLength,
      checksum,
    });
    if (certificateBytes && certificateStorageKey && certificateChecksum) {
      await tx.insert(signatureArtifacts).values({
        workspaceId,
        envelopeId: signatureEnvelopeId,
        documentId: null,
        documentVersionId: null,
        kind: "completion_certificate",
        storageKey: certificateStorageKey,
        mimeType: "application/pdf",
        sizeBytes: certificateBytes.byteLength,
        checksum: certificateChecksum,
      });
    }
    await tx.insert(documentAssociations).values([
      {
        workspaceId,
        documentId: created.id,
        targetType: "offer",
        targetId: offer.id,
        createdById: offer.createdById,
      },
      {
        workspaceId,
        documentId: created.id,
        targetType: "candidate",
        targetId: offer.candidateId,
        createdById: offer.createdById,
      },
    ]);
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: offer.createdById,
      entityType: "document",
      entityId: created.id,
      type: "document.uploaded",
      metadata: {
        provider: "docuseal",
        submissionId,
        signatureEnvelopeId,
        signatureStatus: "signed",
        source,
        hasCompletionCertificate: Boolean(certificateBytes),
      },
    });
    return created.id;
    });
  } catch (error) {
    await removeGeneratedArtifacts([storageKey, certificateStorageKey]);
    return signedDocumentSavedConcurrently(workspaceId, signatureEnvelopeId, error);
  }
}

/**
 * Document-kind counterpart. When a submission was created from the Documents
 * hub (no offer), download the combined signed PDF + audit log and create one
 * immutable signed document that inherits the source document's associations.
 * Idempotent on the signature_artifacts table (envelopeId, kind).
 */
async function persistSignedDocumentForDocumentEnvelope(
  workspaceId: string,
  submissionId: string,
  signatureEnvelopeId: string,
  source: "webhook" | "reconciliation" = "webhook",
): Promise<string | null> {
  const [sourceDoc] = await db
    .select({
      id: documents.id,
      name: documents.name,
      originalName: documents.originalName,
      ownerId: documents.ownerId,
      createdById: documents.createdById,
    })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.signatureEnvelopeRefId, signatureEnvelopeId),
      ),
    )
    .limit(1);
  let sourceDocument = sourceDoc;
  if (!sourceDocument) {
    const [byEnvelopeId] = await db
      .select({
        id: documents.id,
        name: documents.name,
        originalName: documents.originalName,
        ownerId: documents.ownerId,
        createdById: documents.createdById,
      })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          eq(documents.signatureEnvelopeId, submissionId),
          eq(documents.signatureProvider, "docuseal"),
        ),
      )
      .limit(1);
    sourceDocument = byEnvelopeId;
  }
  const candidateId = await retainedCandidateId(workspaceId, signatureEnvelopeId);
  // Retention erases what was not known to be signed. The signed copy is filed
  // under the person it was about.
  if (!sourceDocument && !candidateId) return null;
  const retained = Boolean(candidateId) || sourceDocument?.name === RETAINED_NAME;
  const original = sourceDocument ?? {
    id: null,
    name: RETAINED_NAME,
    originalName: "retained-document.pdf",
    ownerId: null,
    createdById: null,
  };

  const ctx = await freshEsignContext(workspaceId);
  if (!ctx) throw new Error("DocuSeal connection is unavailable.");
  const { combinedUrl, auditUrl } = await resolveSignedUrls(ctx, submissionId);
  const bytes = await downloadDocusealFile(ctx, combinedUrl);
  const checksum = createHash("sha256").update(bytes).digest("hex");

  const baseName = (original.originalName.replace(/\.[^.]+$/, "") || original.name).slice(0, 180);
  const signedOriginalName = retained ? "retained-document.pdf" : `${baseName} — signed.pdf`;
  const storageKey = createDocumentStorageKey(workspaceId, signedOriginalName);
  await storage.put(storageKey, bytes, "application/pdf");

  let certificateBytes: Buffer | null = null;
  if (auditUrl) {
    try {
      certificateBytes = await downloadDocusealFile(ctx, auditUrl);
    } catch (error) {
      log.warn({ error, submissionId }, "docuseal audit log unavailable");
    }
  }
  const certificateChecksum = certificateBytes
    ? createHash("sha256").update(certificateBytes).digest("hex")
    : null;
  const certificateStorageKey = certificateBytes
    ? createDocumentStorageKey(workspaceId, "Signature certificate.pdf")
    : null;
  if (certificateBytes && certificateStorageKey) {
    try {
      await storage.put(certificateStorageKey, certificateBytes, "application/pdf");
    } catch (error) {
      await removeGeneratedArtifacts([storageKey]);
      throw error;
    }
  }

  const sourceAssociationRows = original.id
    ? await db
        .select({ targetType: documentAssociations.targetType, targetId: documentAssociations.targetId })
        .from(documentAssociations)
        .where(
          and(
            eq(documentAssociations.workspaceId, workspaceId),
            eq(documentAssociations.documentId, original.id),
          ),
        )
    : [{ targetType: "candidate" as const, targetId: candidateId }];

  try {
    return await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(documents)
      .values({
        workspaceId,
        name: retained ? RETAINED_NAME : `${original.name} — signed`.slice(0, 255),
        originalName: signedOriginalName,
        mimeType: "application/pdf",
        sizeBytes: bytes.byteLength,
        checksum,
        storageKey,
        status: "active",
        signatureStatus: "signed",
        signatureProvider: "docuseal",
        signatureEnvelopeId: submissionId,
        signatureEnvelopeRefId: signatureEnvelopeId,
        signatureUrl: retained ? null : getDocusealSubmissionUrl(ctx.baseUrl, submissionId),
        ownerId: original.ownerId,
        createdById: original.createdById,
      })
      .returning({ id: documents.id });
    if (!created) throw new Error("Signed document could not be saved.");

    const [version] = await tx
      .insert(documentVersions)
      .values({
        workspaceId,
        documentId: created.id,
        versionNumber: 1,
        storageKey,
        sizeBytes: bytes.byteLength,
        checksum,
        uploadedById: original.createdById,
      })
      .returning({ id: documentVersions.id });
    await tx.insert(signatureArtifacts).values({
      workspaceId,
      envelopeId: signatureEnvelopeId,
      documentId: created.id,
      documentVersionId: version?.id ?? null,
      kind: "signed_document",
      storageKey,
      mimeType: "application/pdf",
      sizeBytes: bytes.byteLength,
      checksum,
    });
    if (certificateBytes && certificateStorageKey && certificateChecksum) {
      await tx.insert(signatureArtifacts).values({
        workspaceId,
        envelopeId: signatureEnvelopeId,
        documentId: null,
        documentVersionId: null,
        kind: "completion_certificate",
        storageKey: certificateStorageKey,
        mimeType: "application/pdf",
        sizeBytes: certificateBytes.byteLength,
        checksum: certificateChecksum,
      });
    }

    const associations = (sourceAssociationRows.length > 0
      ? sourceAssociationRows
      : [{ targetType: "workspace" as const, targetId: null }]
    ).map((row) => ({
      workspaceId,
      documentId: created.id,
      targetType: row.targetType,
      targetId: row.targetId,
      createdById: original.createdById,
    }));
    await tx.insert(documentAssociations).values(associations);

    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: original.createdById,
      entityType: "document",
      entityId: created.id,
      type: "document.uploaded",
      metadata: {
        provider: "docuseal",
        submissionId,
        signatureEnvelopeId,
        signatureStatus: "signed",
        source,
        sourceDocumentId: original.id,
        hasCompletionCertificate: Boolean(certificateBytes),
      },
    });
    return created.id;
    });
  } catch (error) {
    await removeGeneratedArtifacts([storageKey, certificateStorageKey]);
    return signedDocumentSavedConcurrently(workspaceId, signatureEnvelopeId, error);
  }
}
