import "server-only";

import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";

import { db, documentLegalHolds, documents, user } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";

import { resolveDocumentAccessInScope } from "./scope-access";

export type HoldAwaitingRetention = {
  holdId: string;
  documentId: string;
  documentName: string;
  reason: string;
  releasedAt: string;
  releasedByName: string | null;
};

/**
 * Released holds that still keep data: every release made before 0.7. Only
 * those on documents the caller manages.
 */
export async function listHoldsAwaitingRetention(): Promise<HoldAwaitingRetention[]> {
  if (!(await can("documents:manage"))) return [];
  const { organization, user: me, roleKey } = await getWorkspaceContext();
  const rows = await db
    .select({
      holdId: documentLegalHolds.id,
      documentId: documents.id,
      documentName: documents.name,
      reason: documentLegalHolds.reason,
      releasedAt: documentLegalHolds.releasedAt,
      releasedByName: user.name,
    })
    .from(documentLegalHolds)
    .innerJoin(documents, eq(documents.id, documentLegalHolds.documentId))
    .leftJoin(user, eq(user.id, documentLegalHolds.releasedById))
    .where(
      and(
        eq(documentLegalHolds.workspaceId, organization.id),
        isNotNull(documentLegalHolds.releasedAt),
        isNull(documentLegalHolds.retentionResumedAt),
      ),
    )
    .orderBy(desc(documentLegalHolds.releasedAt));
  const access = await Promise.all(
    rows.map((row) =>
      resolveDocumentAccessInScope({
        documentId: row.documentId,
        workspaceId: organization.id,
        userId: me.id,
        roleKey,
      }),
    ),
  );
  return rows
    .filter((_, index) => access[index]?.level === "manage")
    .map((row) => ({ ...row, releasedAt: row.releasedAt!.toISOString() }));
}
