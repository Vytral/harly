import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { candidates, db } from "@harly/db";

import { candidatesOfTargets } from "@/features/candidates/retention-rules";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

/**
 * Everybody a document is filed under, requested from or made from: the people
 * whose records a hold on it protects.
 */
export async function candidatesOfDocument(
  executor: Executor,
  workspaceId: string,
  documentId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        // A merged record is an empty stub: its documents moved on.
        isNull(candidates.mergedIntoId),
        sql`${candidates.id} in (${candidatesOfTargets(sql`
          select "target_type" as type, "target_id" as id from "document_associations"
            where "workspace_id" = ${workspaceId} and "document_id" = ${documentId}::uuid
          union all
          select case when r."application_id" is null then 'candidate' else 'application' end,
              coalesce(r."application_id", r."candidate_id")
            from "document_requests" r
            where r."workspace_id" = ${workspaceId} and r."document_id" = ${documentId}::uuid
          union all
          select 'candidate', f."candidate_id" from "documents" d
            inner join "candidate_files" f on f."id" = d."legacy_candidate_file_id"
            where d."workspace_id" = ${workspaceId} and d."id" = ${documentId}::uuid`)})`,
      ),
    )
    .orderBy(candidates.id);
  return rows.map((row) => row.id);
}

/**
 * Lock those people for the rest of the transaction. Retention and permanent
 * deletion take the same lock before they look for holds, so a hold is either
 * seen by them or waits until they are done.
 */
export async function lockCandidatesOfDocument(
  tx: Tx,
  workspaceId: string,
  documentId: string,
): Promise<void> {
  for (const id of await candidatesOfDocument(tx, workspaceId, documentId)) {
    await tx.select({ id: candidates.id }).from(candidates).where(eq(candidates.id, id)).for("update");
  }
}
