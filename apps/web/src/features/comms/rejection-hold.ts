import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";

/**
 * When the candidate will hear of a rejection they have not been told about, or
 * null. Anything candidate-facing waits until then. For a candidate it is the
 * latest of their applications. The notices are read on the shared connection,
 * so a rejection written by an uncommitted transaction is not seen.
 */
export async function rejectionHold(
  ref: ({ applicationId: string } | { candidateId: string }) & { workspaceId?: string },
  database: typeof db = db,
): Promise<Date | null> {
  const rows = await database
    .select({ id: applications.id, workspaceId: applications.workspaceId })
    .from(applications)
    .where(
      and(
        "applicationId" in ref
          ? eq(applications.id, ref.applicationId)
          : eq(applications.candidateId, ref.candidateId),
        ref.workspaceId ? eq(applications.workspaceId, ref.workspaceId) : undefined,
      ),
    );
  if (rows.length === 0) return null;
  const pending = await pendingRejectionNotices(
    rows[0]!.workspaceId,
    rows.map((row) => row.id),
  );
  return latest([...pending.values()]);
}

export function latest(dates: readonly Date[]): Date | null {
  return dates.reduce<Date | null>((max, date) => (!max || date > max ? date : max), null);
}
