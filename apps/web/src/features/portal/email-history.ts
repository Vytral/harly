import "server-only";

import { and, eq } from "drizzle-orm";

import { activityEvents, db } from "@harly/db";

/** The activity entry an email change leaves; anonymization strips its addresses. */
export const EMAIL_CHANGED_ACTIVITY = "candidate.email_changed";

/** The addresses the candidate signed in with before, lowercased. */
export async function previousEmails(workspaceId: string, candidateId: string): Promise<string[]> {
  const rows = await db
    .select({ metadata: activityEvents.metadata })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, workspaceId),
        eq(activityEvents.entityType, "candidate"),
        eq(activityEvents.entityId, candidateId),
        eq(activityEvents.type, EMAIL_CHANGED_ACTIVITY),
      ),
    );
  return rows.flatMap((row) => {
    const value = (row.metadata as { previousEmail?: unknown } | null)?.previousEmail;
    return typeof value === "string" ? [value.toLowerCase()] : [];
  });
}
