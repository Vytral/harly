import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";

import { applications, db, interviewHolds, interviewInvitations } from "@harly/db";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import { invitationEventPayload } from "./events";

/**
 * Revoke the open invitations of applications that were rejected, withdrawn or
 * hired, and free their holds. Never while the candidate has not heard of the
 * rejection: until then their link behaves as before. Reads already answer
 * "closed" without this, so it changes nothing they can see.
 */
export async function revokeInvitationsOfClosedApplications(input: {
  workspaceId: string;
  applicationIds: readonly string[];
  database?: typeof db;
  now?: Date;
}): Promise<number> {
  const database = input.database ?? db;
  if (input.applicationIds.length === 0) return 0;
  const held = await pendingRejectionNotices(
    input.workspaceId,
    input.applicationIds,
    input.now ?? new Date(),
    database,
  );
  const ids = input.applicationIds.filter((id) => !held.has(id));
  if (ids.length === 0) return 0;

  const events = await database.transaction(async (tx) => {
    const rows = await tx
      .update(interviewInvitations)
      .set({ status: "revoked", closeReason: "application_closed", updatedAt: new Date() })
      .where(
        and(
          eq(interviewInvitations.workspaceId, input.workspaceId),
          inArray(interviewInvitations.applicationId, ids),
          eq(interviewInvitations.status, "open"),
          // Reopened meanwhile: its link stays.
          sql`exists (select 1 from ${applications} where ${and(
            eq(applications.id, interviewInvitations.applicationId),
            ne(applications.status, "active"),
          )})`,
        ),
      )
      .returning();
    if (rows.length === 0) return [];
    await tx.delete(interviewHolds).where(inArray(interviewHolds.invitationId, rows.map((row) => row.id)));
    const persisted = [];
    for (const row of rows) {
      persisted.push(
        await persistDomainEvent(tx, {
          name: "interview_invitation.revoked",
          workspaceId: row.workspaceId,
          aggregateType: "interview_invitation",
          aggregateId: row.id,
          payload: { ...invitationEventPayload(row), reason: "application_closed" },
        }),
      );
    }
    return persisted;
  });
  await publishPersistedDomainEvents(events, database);
  return events.length;
}

/** For the cron job, when the revocation that follows a decision did not run. */
export async function revokeLeftoverInvitations(only?: { workspaceId: string }): Promise<number> {
  const rows = (await db.execute(sql`
    select distinct inv."workspace_id", inv."application_id"
    from "interview_invitations" inv
    join "applications" a on a."id" = inv."application_id"
    where inv."status" = 'open' and a."status" <> 'active'
      ${only ? sql`and inv."workspace_id" = ${only.workspaceId}` : sql``}
    limit 200
  `)) as unknown as Array<{ workspace_id: string; application_id: string }>;
  let revoked = 0;
  for (const [workspaceId, group] of Map.groupBy(rows, (row) => row.workspace_id)) {
    revoked += await revokeInvitationsOfClosedApplications({
      workspaceId,
      applicationIds: group.map((row) => row.application_id),
    });
  }
  return revoked;
}

/**
 * A restored candidate's open links work again, but their offered times are no
 * longer reserved: while the record was in the trash somebody else may have
 * been offered them. Booking checks each time as usual.
 */
export async function releaseHoldsOfRestored(
  workspaceId: string,
  candidateId: string,
  database: Pick<typeof db, "delete" | "select"> = db,
): Promise<void> {
  await database.delete(interviewHolds).where(
    and(
      eq(interviewHolds.workspaceId, workspaceId),
      inArray(
        interviewHolds.invitationId,
        database
          .select({ id: interviewInvitations.id })
          .from(interviewInvitations)
          .where(and(eq(interviewInvitations.workspaceId, workspaceId), eq(interviewInvitations.candidateId, candidateId))),
      ),
    ),
  );
}
