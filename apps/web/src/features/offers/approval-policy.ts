import "server-only";

import { and, eq } from "drizzle-orm";

import { db, member, offerApprovals, workspaceSettings } from "@harly/db";

import { getRolePermissions } from "@/features/workspaces/permissions-server";

type Database = typeof db;

/** Whether the workspace requires an approved offer before it can be sent. */
export async function workspaceRequiresOfferApproval(
  workspaceId: string,
  database: Database = db,
): Promise<boolean> {
  const [row] = await database
    .select({ required: workspaceSettings.offersRequireApproval })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.required ?? false;
}

/** Members whose role holds `offers:approve`. */
export async function listOfferApproverIds(
  workspaceId: string,
  database: Database = db,
): Promise<string[]> {
  const members = await database
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(eq(member.organizationId, workspaceId));
  const permissionsByRole = new Map<string, boolean>();
  const approvers: string[] = [];
  for (const row of members) {
    let allowed = permissionsByRole.get(row.role);
    if (allowed === undefined) {
      allowed = (await getRolePermissions(workspaceId, row.role)).includes(
        "offers:approve",
      );
      permissionsByRole.set(row.role, allowed);
    }
    if (allowed) approvers.push(row.userId);
  }
  return approvers;
}

/**
 * Whether an approval request for this offer is waiting for an approver. An
 * offer in that state is still a `draft`; it can be neither edited nor sent
 * until the request is decided or taken back.
 */
export async function hasPendingApproval(
  workspaceId: string,
  offerId: string,
  database: Pick<Database, "select"> = db,
): Promise<boolean> {
  const [row] = await database
    .select({ id: offerApprovals.id })
    .from(offerApprovals)
    .where(
      and(
        eq(offerApprovals.workspaceId, workspaceId),
        eq(offerApprovals.offerId, offerId),
        eq(offerApprovals.status, "pending"),
      ),
    )
    .limit(1);
  return Boolean(row);
}
