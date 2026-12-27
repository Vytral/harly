import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  candidateFiles,
  db,
  documentRequestPackages,
  documentRequests,
  documents,
  documentAssociations,
  documentVersions,
  savedSignatures,
  signatureArtifacts,
  signatureRecipients,
} from "@harly/db";

import { associatedDocumentIds, candidateDocumentIds } from "./context";
import { cascade, excluded, handled, keptAsEvidence, type CandidateLifecycle, type CandidateRef, type Executor } from "./contract";
import { workspaceStorageKeyFromUrl } from "./storage-key";
import { keep, REDACTED } from "./values";

const BY_DOCUMENT = excluded("belongs to a document, which is handled");

function signatureKeys(executor: Executor, ref: CandidateRef) {
  return executor
    .select({ storageKey: savedSignatures.storageKey })
    .from(savedSignatures)
    .where(
      and(
        eq(savedSignatures.workspaceId, ref.workspaceId),
        eq(savedSignatures.ownerType, "candidate"),
        eq(savedSignatures.ownerId, ref.candidateId),
      ),
    );
}

const candidateSignatures = (ref: CandidateRef) =>
  and(
    eq(savedSignatures.workspaceId, ref.workspaceId),
    eq(savedSignatures.ownerType, "candidate"),
    eq(savedSignatures.ownerId, ref.candidateId),
  );

/** Files, hub documents, document requests and signature images. */
export const documentsLifecycle: CandidateLifecycle = {
  domain: "documents",
  tables: {
    candidate_files: {
      merge: handled,
      anonymize: handled,
      erase: cascade("candidate_files_candidate_id_candidates_id_fk"),
      export: handled,
    },
    document_associations: {
      merge: handled,
      anonymize: cascade("document_associations_document_id_documents_id_fk"),
      erase: cascade("document_associations_document_id_documents_id_fk"),
      export: excluded("links; the candidate's files are exported"),
    },
    documents: {
      merge: BY_DOCUMENT,
      anonymize: handled,
      erase: handled,
      export: excluded("the candidate's files are exported"),
    },
    document_versions: {
      merge: BY_DOCUMENT,
      anonymize: cascade("document_versions_document_id_documents_id_fk"),
      erase: cascade("document_versions_document_id_documents_id_fk"),
      export: excluded("the candidate's files are exported"),
    },
    document_requests: {
      merge: handled,
      anonymize: handled,
      erase: cascade("document_requests_candidate_id_candidates_id_fk"),
      export: excluded("internal checklist"),
    },
    document_request_packages: {
      merge: handled,
      anonymize: excluded("status and dates only"),
      erase: cascade("document_request_packages_candidate_id_candidates_id_fk"),
      export: excluded("internal checklist"),
    },
    saved_signatures: {
      merge: handled,
      anonymize: handled,
      erase: handled,
      export: excluded("the signature image itself"),
    },
    signature_recipients: {
      merge: handled,
      anonymize: keptAsEvidence("signature evidence"),
      erase: keptAsEvidence("signature evidence"),
      export: excluded("signature evidence"),
    },
  },
  storageKeys: {
    async purge({ executor, workspaceId, candidateId, applicationIds }) {
      const ids = await associatedDocumentIds(executor, { workspaceId, candidateId }, applicationIds);
      const [current, versions, files] = await Promise.all([
        ids.length > 0
          ? executor.select({ storageKey: documents.storageKey }).from(documents).where(inArray(documents.id, ids))
          : [],
        ids.length > 0
          ? executor
              .select({ storageKey: documentVersions.storageKey })
              .from(documentVersions)
              .where(inArray(documentVersions.documentId, ids))
          : [],
        executor.select({ fileUrl: candidateFiles.fileUrl }).from(candidateFiles).where(eq(candidateFiles.candidateId, candidateId)),
      ]);
      return [
        ...current.map((row) => row.storageKey),
        ...versions.map((row) => row.storageKey),
        ...files.map((row) => workspaceStorageKeyFromUrl(workspaceId, row.fileUrl)),
      ].filter((key): key is string => Boolean(key));
    },
    async anonymizeExtended({ executor, workspaceId, candidateId }) {
      const signatures = await signatureKeys(executor, { workspaceId, candidateId });
      return signatures
        .map((row) => row.storageKey)
        .filter((key) => key.startsWith(`workspaces/${workspaceId}/`) || key.startsWith(`mailboxes/${workspaceId}/`));
    },
    async erase({ executor, workspaceId, candidateId, applicationIds }) {
      const ref = { workspaceId, candidateId };
      const ids = await candidateDocumentIds(executor, ref, applicationIds);
      const none = ids.length === 0;
      const [files, current, versions, artifacts, signatures] = await Promise.all([
        executor
          .select({ fileUrl: candidateFiles.fileUrl })
          .from(candidateFiles)
          .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId))),
        none
          ? []
          : executor
              .select({ storageKey: documents.storageKey })
              .from(documents)
              .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, ids))),
        none
          ? []
          : executor
              .select({ storageKey: documentVersions.storageKey })
              .from(documentVersions)
              .where(and(eq(documentVersions.workspaceId, workspaceId), inArray(documentVersions.documentId, ids))),
        none
          ? []
          : executor
              .select({ storageKey: signatureArtifacts.storageKey })
              .from(signatureArtifacts)
              .where(and(eq(signatureArtifacts.workspaceId, workspaceId), inArray(signatureArtifacts.documentId, ids))),
        signatureKeys(executor, ref),
      ]);
      return {
        keys: [
          ...files.map((row) => row.fileUrl),
          ...current.map((row) => row.storageKey),
          ...versions.map((row) => row.storageKey),
          ...artifacts.map((row) => row.storageKey),
          ...signatures.map((row) => row.storageKey),
        ],
        stats: {
          candidateFiles: files.length,
          documents: ids.length,
          documentVersions: versions.length,
          signatureArtifacts: artifacts.length,
          savedSignatures: signatures.length,
        },
      };
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx.update(candidateFiles).set({ candidateId: survivorId }).where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, duplicateId)));
    await tx.update(documentRequests).set({ candidateId: survivorId }).where(and(eq(documentRequests.workspaceId, workspaceId), eq(documentRequests.candidateId, duplicateId)));
    await tx.update(documentRequestPackages).set({ candidateId: survivorId }).where(and(eq(documentRequestPackages.workspaceId, workspaceId), eq(documentRequestPackages.candidateId, duplicateId)));
    await tx
      .update(documentAssociations)
      .set({ targetId: survivorId })
      .where(
        and(
          eq(documentAssociations.workspaceId, workspaceId),
          eq(documentAssociations.targetType, "candidate"),
          eq(documentAssociations.targetId, duplicateId),
          // The survivor already holds the document: keep one association.
          sql`not exists (select 1 from document_associations kept where kept.document_id = ${documentAssociations.documentId} and kept.target_type = 'candidate' and kept.target_id = ${survivorId})`,
        ),
      );
    await tx
      .delete(documentAssociations)
      .where(
        and(
          eq(documentAssociations.workspaceId, workspaceId),
          eq(documentAssociations.targetType, "candidate"),
          eq(documentAssociations.targetId, duplicateId),
        ),
      );
    await tx
      .update(savedSignatures)
      .set({ ownerId: survivorId })
      .where(candidateSignatures({ workspaceId, candidateId: duplicateId }));
    // Signature recipients record which candidate they were created for. The
    // survivor now owns the offer, so the portal must see its signer as theirs.
    // The provider's own copy (DocuSeal external_id) cannot change; the portal
    // follows the merge pointer for that (see resolveMergedCandidateId).
    await tx
      .update(signatureRecipients)
      .set({ clientUserId: survivorId })
      .where(
        and(
          eq(signatureRecipients.workspaceId, workspaceId),
          eq(signatureRecipients.clientUserId, duplicateId),
        ),
      );
  },
  async purge({ tx, workspaceId, candidateId, documentIds }) {
    if (documentIds.length > 0) {
      await tx.delete(documents).where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, documentIds)));
    }
    await tx.delete(candidateFiles).where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId)));
  },
  async anonymizeExtended({ tx, workspaceId, candidateId }) {
    await tx
      .update(documentRequests)
      .set({
        title: REDACTED,
        instructions: null,
        reviewNote: null,
        updatedAt: keep(documentRequests.updatedAt),
      })
      .where(and(eq(documentRequests.workspaceId, workspaceId), eq(documentRequests.candidateId, candidateId)));
    // The reusable signature image. Signature evidence is kept elsewhere.
    await tx.delete(savedSignatures).where(candidateSignatures({ workspaceId, candidateId }));
  },
  async erase({ tx, workspaceId, candidateId, applicationIds }) {
    const ids = await candidateDocumentIds(tx, { workspaceId, candidateId }, applicationIds);
    if (ids.length > 0) {
      await tx.delete(documents).where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, ids)));
    }
    await tx.delete(savedSignatures).where(candidateSignatures({ workspaceId, candidateId }));
  },
  async export({ workspaceId, candidateId }) {
    return {
      files: await db
        .select({
          fileName: candidateFiles.fileName,
          fileType: candidateFiles.fileType,
          fileSize: candidateFiles.fileSize,
          parsedSummary: candidateFiles.parsedSummary,
          parsedSkills: candidateFiles.parsedSkills,
          parsedEducation: candidateFiles.parsedEducation,
          parsedExperienceYears: candidateFiles.parsedExperienceYears,
          parsedExperience: candidateFiles.parsedExperience,
          parsedEducationItems: candidateFiles.parsedEducationItems,
          createdAt: candidateFiles.createdAt,
        })
        .from(candidateFiles)
        .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId)))
        .orderBy(asc(candidateFiles.createdAt)),
    };
  },
};
