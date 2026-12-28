import "server-only";

import { and, eq, inArray, isNotNull, not, sql } from "drizzle-orm";

import { db, documentLegalHolds } from "@harly/db";

import { detector, type ChatPerson } from "./retention-chats";
import { holdBlocks } from "./retention-rules";

/**
 * What happens to the record of a legal hold when the person behind the
 * document is erased: who placed and lifted it, and when, stay.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const REDACTED = "Redacted";

const ofDocuments = (workspaceId: string, documentIds: readonly string[]) =>
  and(
    eq(documentLegalHolds.workspaceId, workspaceId),
    inArray(documentLegalHolds.documentId, [...documentIds]),
  );

/** Remove the reasons and references that name the person. */
export async function redactHoldRecords(
  tx: Tx,
  workspaceId: string,
  documentIds: readonly string[],
  person: ChatPerson,
): Promise<void> {
  if (documentIds.length === 0) return;
  const names = detector(person, []);
  const rows = await tx
    .select({
      id: documentLegalHolds.id,
      reason: documentLegalHolds.reason,
      releaseReason: documentLegalHolds.releaseReason,
      reference: documentLegalHolds.reference,
      updatedAt: documentLegalHolds.updatedAt,
    })
    .from(documentLegalHolds)
    .where(ofDocuments(workspaceId, documentIds));
  for (const row of rows) {
    const redacted = {
      ...(names(row.reason) ? { reason: REDACTED } : {}),
      ...(row.releaseReason && names(row.releaseReason) ? { releaseReason: REDACTED } : {}),
      ...(row.reference && names(row.reference) ? { reference: REDACTED } : {}),
    };
    if (Object.keys(redacted).length === 0) continue;
    await tx
      .update(documentLegalHolds)
      .set({ ...redacted, updatedAt: row.updatedAt })
      .where(eq(documentLegalHolds.id, row.id));
  }
}

/**
 * Let go of documents about to be deleted. The only place a hold loses its
 * document: the column allows it for any row, so the condition here is what
 * keeps it from an active hold. A hold that still blocks keeps its document,
 * and the foreign key then refuses the deletion.
 */
export async function detachLiftedHolds(
  tx: Tx,
  workspaceId: string,
  documentIds: readonly string[],
): Promise<void> {
  if (documentIds.length === 0) return;
  await tx
    .update(documentLegalHolds)
    .set({ documentId: null, updatedAt: sql`${documentLegalHolds.updatedAt}` })
    .where(
      and(
        ofDocuments(workspaceId, documentIds),
        isNotNull(documentLegalHolds.releasedAt),
        not(holdBlocks('"document_legal_holds"')),
      ),
    );
}
