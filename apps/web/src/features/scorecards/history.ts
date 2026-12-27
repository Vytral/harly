import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { auditLogs, db, evaluationRubrics } from "@harly/db";

export const SCORECARD_UPDATED_ACTION = "scorecard.updated";

/** When each scorecard was last changed by its author after submitting. */
export async function loadScorecardEdits(workspaceId: string, scorecardIds: string[]) {
  const edits = new Map<string, Date>();
  if (scorecardIds.length === 0) return edits;
  const rows = await db
    .select({ id: auditLogs.resourceId, at: auditLogs.createdAt })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.workspaceId, workspaceId),
        eq(auditLogs.action, SCORECARD_UPDATED_ACTION),
        eq(auditLogs.resourceType, "scorecard"),
        inArray(auditLogs.resourceId, scorecardIds),
      ),
    );
  for (const row of rows) {
    if (row.id && row.at > (edits.get(row.id) ?? new Date(0))) edits.set(row.id, row.at);
  }
  return edits;
}

export async function loadRubricVersions(workspaceId: string, rubricIds: (string | null)[]) {
  const wanted = [...new Set(rubricIds.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map<string, number>();
  const rows = await db
    .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(and(eq(evaluationRubrics.workspaceId, workspaceId), inArray(evaluationRubrics.id, wanted)));
  return new Map(rows.map((row) => [row.id, row.version]));
}
