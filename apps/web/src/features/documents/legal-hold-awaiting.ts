import "server-only";

import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db, documentLegalHolds, documents, user } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { roleIsAllPowerful } from "@/features/workspaces/permissions";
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

export type RemovedDocumentHold = {
  holdId: string;
  reason: string;
  reference: string | null;
  placedAt: string;
  placedByName: string | null;
  releaseReason: string | null;
  releasedAt: string;
  releasedByName: string | null;
};

const placer = alias(user, "removed_hold_placer");

/**
 * Holds whose document has been erased since. No access rule of a document
 * covers them any more, so only owners and admins, who could open every
 * document, see them.
 */
export async function listHoldsOfRemovedDocuments(): Promise<RemovedDocumentHold[]> {
  const { organization, roleKey } = await getWorkspaceContext();
  if (!roleIsAllPowerful(roleKey)) return [];
  const rows = await db
    .select({
      holdId: documentLegalHolds.id,
      reason: documentLegalHolds.reason,
      reference: documentLegalHolds.reference,
      placedAt: documentLegalHolds.placedAt,
      placedByName: placer.name,
      releaseReason: documentLegalHolds.releaseReason,
      releasedAt: documentLegalHolds.releasedAt,
      releasedByName: user.name,
    })
    .from(documentLegalHolds)
    .leftJoin(placer, eq(placer.id, documentLegalHolds.placedById))
    .leftJoin(user, eq(user.id, documentLegalHolds.releasedById))
    .where(
      and(
        eq(documentLegalHolds.workspaceId, organization.id),
        isNull(documentLegalHolds.documentId),
        isNotNull(documentLegalHolds.releasedAt),
      ),
    )
    .orderBy(desc(documentLegalHolds.releasedAt))
    .limit(200);
  return rows.map((row) => ({
    ...row,
    placedAt: row.placedAt.toISOString(),
    releasedAt: row.releasedAt!.toISOString(),
  }));
}
