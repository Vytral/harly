import { columnsExcept, flagsOf, inOrder, tableSection, version } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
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

import { candidateDocumentIds } from "./context";
import { byRetention, cascade, excluded, handled, keptAsEvidence, type CandidateLifecycle, type AccessSection, type CandidateRef, type Executor } from "./contract";
import { workspaceStorageKeyFromUrl } from "./storage-key";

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
      anonymize: byRetention,
      erase: cascade("candidate_files_candidate_id_candidates_id_fk"),
      export: handled,
      accessExport: handled,
    },
    document_associations: {
      merge: handled,
      anonymize: cascade("document_associations_document_id_documents_id_fk"),
      erase: cascade("document_associations_document_id_documents_id_fk"),
      export: excluded("links; the candidate's files are exported"),
      accessExport: excluded("links between records and documents; the documents are exported"),
    },
    documents: {
      merge: BY_DOCUMENT,
      anonymize: byRetention,
      erase: handled,
      export: excluded("the candidate's files are exported"),
      accessExport: handled,
    },
    document_versions: {
      merge: BY_DOCUMENT,
      anonymize: cascade("document_versions_document_id_documents_id_fk"),
      erase: cascade("document_versions_document_id_documents_id_fk"),
      export: excluded("the candidate's files are exported"),
      accessExport: handled,
    },
    document_requests: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("document_requests_candidate_id_candidates_id_fk"),
      export: excluded("internal checklist"),
      accessExport: handled,
    },
    document_request_packages: {
      merge: handled,
      anonymize: excluded("status and dates only"),
      erase: cascade("document_request_packages_candidate_id_candidates_id_fk"),
      export: excluded("internal checklist"),
      accessExport: excluded("derived: the status of requests that are listed one by one"),
    },
    saved_signatures: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("the signature image itself"),
      accessExport: handled,
    },
    signature_recipients: {
      merge: handled,
      anonymize: keptAsEvidence("signature evidence"),
      erase: keptAsEvidence("signature evidence"),
      export: excluded("signature evidence"),
      accessExport: handled,
    },
  },
  storageKeys: {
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
  async erase({ tx, workspaceId, candidateId, applicationIds }) {
    const ids = await candidateDocumentIds(tx, { workspaceId, candidateId }, applicationIds);
    if (ids.length > 0) {
      await tx.delete(documents).where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, ids)));
    }
    await tx.delete(savedSignatures).where(candidateSignatures({ workspaceId, candidateId }));
  },
  async export({ workspaceId, candidateId }) {
    const [rows, sent, attached] = await Promise.all([
      db
        .select({
          fileUrl: candidateFiles.fileUrl,
          uploadedById: candidateFiles.uploadedById,
          file: {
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
          },
        })
        .from(candidateFiles)
        .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId)))
        .orderBy(asc(candidateFiles.createdAt), asc(candidateFiles.id)),
      db
        .select({ snapshot: applications.snapshot })
        .from(applications)
        .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId))),
      // Files a member attached, from the activity it leaves. The file itself
      // loses its uploader when that account is deleted.
      db
        .select({ fileUrl: sql<string | null>`${activityEvents.metadata}->>'fileUrl'` })
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.workspaceId, workspaceId),
            eq(activityEvents.entityType, "candidate"),
            eq(activityEvents.entityId, candidateId),
            eq(activityEvents.type, "file.uploaded"),
            // The portal leaves the same activity for what the candidate uploads.
            sql`${activityEvents.metadata}->>'via' is distinct from 'candidate'`,
          ),
        ),
    ]);
    const ofTeam = new Set<unknown>(attached.map((row) => row.fileUrl));
    const resumes = new Set(sent.map((row) => (row.snapshot as { resumeUrl?: unknown } | null)?.resumeUrl));
    // What the person gave, and the resume of each application whoever added it.
    // Other files of the team may hold their opinion: left out, and counted.
    const theirs = rows.filter(
      (row) => resumes.has(row.fileUrl) || (row.uploadedById === null && !ofTeam.has(row.fileUrl)),
    );
    return { files: theirs.map((row) => row.file), filesNotIncluded: rows.length - theirs.length };
  },
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds } = context;
    const ref = { workspaceId, candidateId };
    const fileRows = () =>
      db
        .select({ id: candidateFiles.id, name: candidateFiles.fileName, url: candidateFiles.fileUrl, size: candidateFiles.fileSize })
        .from(candidateFiles)
        .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId)))
        .orderBy(asc(candidateFiles.createdAt), asc(candidateFiles.id));
    const theirDocuments = async () => {
      const ids = await candidateDocumentIds(db, ref, applicationIds);
      return and(eq(documents.workspaceId, workspaceId), inArray(documents.id, ids));
    };
    const documentFiles = async () => {
      const where = await theirDocuments();
      const [current, versions] = await Promise.all([
        db.select({ id: documents.id, key: documents.storageKey, name: documents.originalName, size: documents.sizeBytes }).from(documents).where(where),
        db
          .select({ documentId: documentVersions.documentId, key: documentVersions.storageKey, number: documentVersions.versionNumber, size: documentVersions.sizeBytes })
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.workspaceId, workspaceId),
              inArray(documentVersions.documentId, db.select({ id: documents.id }).from(documents).where(where)),
            ),
          )
          .orderBy(asc(documentVersions.documentId), asc(documentVersions.versionNumber)),
      ]);
      const names = new Map(current.map((row) => [row.id, row.name]));
      const found = new Map(current.map((row) => [row.key, { entryId: row.id, storageKey: row.key, name: row.name, size: row.size as number | null }]));
      for (const row of versions) {
        if (found.has(row.key)) continue;
        found.set(row.key, { entryId: row.documentId, storageKey: row.key, name: `v${row.number} ${names.get(row.documentId)}`, size: row.size });
      }
      return [...found.values()];
    };
    const documentSection: AccessSection = {
      key: "documents",
      tables: ["documents", "document_versions"],
      async list() {
        const rows = await db
          .select({ id: documents.id, updatedAt: documents.updatedAt })
          .from(documents)
          .where(await theirDocuments())
          .orderBy(asc(documents.createdAt), asc(documents.id));
        return rows.map((row) => ({ id: row.id, version: version(row.updatedAt), flags: flagsOf(context, row) }));
      },
      async load(ids) {
        const rows = await db
          .select(columnsExcept(documents, "storageKey", "workflowEffectId", "signatureEnvelopeId", "signatureUrl", "fieldsSnapshot"))
          .from(documents)
          .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, [...ids])));
        return inOrder(ids, rows.map((row) => ({ id: String(row.id), fields: row })));
      },
      files: documentFiles,
    };
    const signatures = () =>
      db
        .select({ id: savedSignatures.id, key: savedSignatures.storageKey, size: savedSignatures.sizeBytes, type: savedSignatures.mimeType })
        .from(savedSignatures)
        .where(candidateSignatures(ref));
    return [
      tableSection(context, "files", {
        table: candidateFiles,
        where: and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidateId)),
        columns: columnsExcept(candidateFiles, "fileUrl", "contentHash"),
        files: async () =>
          (await fileRows()).flatMap((row) => {
            const storageKey = workspaceStorageKeyFromUrl(workspaceId, row.url);
            // A file kept elsewhere cannot be read; the export says so.
            return [{ entryId: row.id, storageKey: storageKey ?? "", name: row.name, size: row.size }];
          }),
      }),
      documentSection,
      tableSection(context, "documentRequests", {
        table: documentRequests,
        where: and(
          eq(documentRequests.workspaceId, workspaceId),
          or(eq(documentRequests.candidateId, candidateId), inArray(documentRequests.applicationId, applicationIds)),
        ),
        columns: columnsExcept(documentRequests, "workflowEffectId"),
      }),
      tableSection(context, "savedSignatures", {
        table: savedSignatures,
        where: candidateSignatures(ref),
        columns: columnsExcept(savedSignatures, "storageKey", "ownerId", "ownerType"),
        files: async () =>
          (await signatures()).map((row) => ({
            entryId: row.id,
            storageKey: row.key,
            name: `signature.${row.type.includes("svg") ? "svg" : "png"}`,
            size: row.size,
          })),
      }),
    ];
  },
};
