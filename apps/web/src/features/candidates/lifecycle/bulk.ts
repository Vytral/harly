import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { bulkOperationItems } from "@harly/db";

import { cascade, excluded, excludedFromAll, handled, type CandidateLifecycle } from "./contract";

/** Bulk operations (design 03). Items hold ids and enum values only. */
export const bulkLifecycle: CandidateLifecycle = {
  domain: "bulk",
  tables: {
    bulk_operation_items: {
      merge: handled,
      anonymize: excluded("ids and enum values only, kept for undo and counts"),
      erase: cascade("bulk_operation_items_candidate_id_candidates_id_fk"),
      export: excluded("bulk bookkeeping; the changes are in the application"),
      accessExport: excluded("work queue of bulk actions; the changes are in the application"),
    },
    bulk_operations: excludedFromAll("no candidate column; purged after 90 days"),
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    // Nothing still pending may act on the merged record.
    await tx
      .update(bulkOperationItems)
      .set({ status: "skipped", reasonCode: "merged" })
      .where(
        and(
          eq(bulkOperationItems.workspaceId, workspaceId),
          eq(bulkOperationItems.candidateId, duplicateId),
          eq(bulkOperationItems.status, "pending"),
        ),
      );
    // One item per operation and target.
    await tx.execute(sql`
      delete from bulk_operation_items dup using bulk_operation_items kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.operation_id = kept.operation_id
        and dup.application_id is not distinct from kept.application_id
    `);
    await tx
      .update(bulkOperationItems)
      .set({ candidateId: survivorId })
      .where(
        and(
          eq(bulkOperationItems.workspaceId, workspaceId),
          eq(bulkOperationItems.candidateId, duplicateId),
        ),
      );
  },
};
