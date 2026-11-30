import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { db, documentVersions, documents } from "@harly/db";

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Append a new current version to an existing document inside the caller's
 * transaction: the previous versions stop being current, the new row takes the
 * next version number and the document row mirrors the new file. The caller
 * owns authorization and any signature-state guard (and should hold the
 * document row lock when a concurrent signature could race the replacement).
 */
export async function appendDocumentVersion(
  tx: DatabaseTransaction,
  input: {
    workspaceId: string;
    documentId: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    checksum: string;
    storageKey: string;
    uploadedById: string | null;
  },
): Promise<{ versionNumber: number }> {
  const [current] = await tx
    .select({ versionNumber: documentVersions.versionNumber })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, input.documentId))
    .orderBy(desc(documentVersions.versionNumber))
    .limit(1);
  const versionNumber = (current?.versionNumber ?? 0) + 1;
  await tx
    .update(documentVersions)
    .set({ isCurrent: false })
    .where(eq(documentVersions.documentId, input.documentId));
  await tx.insert(documentVersions).values({
    workspaceId: input.workspaceId,
    documentId: input.documentId,
    versionNumber,
    storageKey: input.storageKey,
    sizeBytes: input.sizeBytes,
    checksum: input.checksum,
    mimeType: input.mimeType,
    uploadedById: input.uploadedById,
  });
  await tx
    .update(documents)
    .set({
      storageKey: input.storageKey,
      sizeBytes: input.sizeBytes,
      checksum: input.checksum,
      mimeType: input.mimeType,
      originalName: input.originalName.replace(/[\r\n]/g, ""),
    })
    .where(and(eq(documents.id, input.documentId), eq(documents.workspaceId, input.workspaceId)));
  return { versionNumber };
}
