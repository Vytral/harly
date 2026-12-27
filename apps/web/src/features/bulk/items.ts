import "server-only";

import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import { bulkOperationItems, bulkOperations, db, emailOutbox, type BulkOperation } from "@harly/db";

import type { BulkParams, BulkReason } from "./types";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `bulk_operations.params`. */
export type StoredParams =
  | BulkParams
  | { action: "undo"; sourceId: string; sourceAction: "move" | "reject" };

/**
 * `bulk_operation_items.previous`: the state the person confirmed, which the
 * item requires when it runs, and what an undo needs. Ids and enum values only.
 */
export type ItemState = {
  stageId?: string;
  status?: string;
  ownerId?: string | null;
  /** Where the change left the application. */
  result?: { stageId: string; status: string };
};

export const paramsOf = (operation: BulkOperation) => operation.params as StoredParams;

/** Ids sort in selection order, so people are processed, and moved, as listed. */
export const orderedId = (index: number) =>
  `${index.toString(16).padStart(8, "0")}${randomUUID().slice(8)}`;

export const inOperation = (operation: Pick<BulkOperation, "id" | "workspaceId">) =>
  and(
    eq(bulkOperationItems.workspaceId, operation.workspaceId),
    eq(bulkOperationItems.operationId, operation.id),
  );

export async function itemCounts(operation: Pick<BulkOperation, "id" | "workspaceId">, database: Tx | typeof db = db) {
  const rows = await database
    .select({ status: bulkOperationItems.status, value: sql<number>`count(*)::int` })
    .from(bulkOperationItems)
    .where(inOperation(operation))
    .groupBy(bulkOperationItems.status);
  const counts = { pending: 0, done: 0, failed: 0, skipped: 0, undone: 0 };
  for (const row of rows) counts[row.status] = row.value;
  return counts;
}

/**
 * Settles one item that is still pending. Every change to a person commits
 * together with this, so an item runs exactly once whoever picks it up.
 */
export async function settleItem(
  database: Tx | typeof db,
  itemId: string,
  status: "done" | "skipped" | "failed",
  reason: BulkReason | null = null,
  previous?: ItemState,
): Promise<boolean> {
  const rows = await database
    .update(bulkOperationItems)
    .set({
      status,
      reasonCode: reason,
      processedAt: new Date(),
      ...(previous ? { previous } : {}),
    })
    .where(and(eq(bulkOperationItems.id, itemId), eq(bulkOperationItems.status, "pending")))
    .returning({ id: bulkOperationItems.id });
  return rows.length > 0;
}

/** Whether any email this operation caused has left, which ends Undo. */
export async function operationEmailSent(operation: BulkOperation): Promise<boolean> {
  const [row] = await db
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, operation.workspaceId),
        sql`${emailOutbox.kind} in ('pipeline.rejected', 'pipeline.stage')`,
        sql`(${emailOutbox.sentAt} is not null or ${emailOutbox.status} = 'processing')`,
        sql`${emailOutbox.createdAt} >= ${operation.createdAt.toISOString()}::timestamptz`,
        // `in`, not a correlated `exists`: both sides can hold 10,000 rows.
        sql`${emailOutbox.payload} ->> 'applicationId' in (select ${bulkOperationItems.applicationId}::text from ${bulkOperationItems} where ${bulkOperationItems.operationId} = ${operation.id} and ${bulkOperationItems.status} = 'done')`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function ownOperation(workspaceId: string, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(bulkOperations)
    .where(
      and(
        eq(bulkOperations.workspaceId, workspaceId),
        eq(bulkOperations.createdById, userId),
        eq(bulkOperations.id, id),
      ),
    )
    .limit(1);
  return row ?? null;
}
