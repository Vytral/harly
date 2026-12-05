import "server-only";

import { and, eq } from "drizzle-orm";

import { candidates, db } from "@harly/db";

/**
 * Where an old link to a merged candidate leads: the surviving candidate's
 * id, followed through any chain of earlier merges. Null when the candidate
 * was not merged.
 */
export async function resolveMergedCandidateId(
  workspaceId: string,
  candidateId: string,
): Promise<string | null> {
  let current = candidateId;
  for (let depth = 0; depth < 10; depth += 1) {
    const [row] = await db
      .select({ mergedIntoId: candidates.mergedIntoId })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, current)))
      .limit(1);
    if (!row?.mergedIntoId) return current === candidateId ? null : current;
    current = row.mergedIntoId;
  }
  return null;
}

