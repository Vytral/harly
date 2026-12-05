import "server-only";

import { and, eq, notExists } from "drizzle-orm";

import { applications, candidates, db } from "@harly/db";

/**
 * SQL: the candidate has no hired application. Trashing refuses a candidate
 * with a hired application on every path (dashboard, bulk, REST): a hire is
 * part of the company's record. Only a legal erasure (DSAR) may override that.
 */
export function hasNoHiredApplication(workspaceId: string) {
  return notExists(
    db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, candidates.id),
          eq(applications.status, "hired"),
        ),
      ),
  );
}
