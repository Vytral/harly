import "server-only";

import { getActiveMemberPolicy } from "@/features/jobs/member-access";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import type { Permission } from "@/features/workspaces/permissions";

import type { StoredParams } from "./items";
import type { BulkOperationAction } from "./types";

const PERMISSION: Record<BulkOperationAction, Permission> = {
  move: "candidates:move",
  reject: "candidates:reject",
  owner: "candidates:edit",
  tag: "candidates:edit",
  pool: "candidates:edit",
  email: "collab:write",
  undo: "candidates:edit",
};

export function mayRun(actor: WorkspaceSearchActor, action: BulkOperationAction): boolean {
  return actorHasPermission(actor, "candidates:view") && actorHasPermission(actor, PERMISSION[action]);
}

/** The creator as they are now; null once they are no longer an active member. */
export async function memberActor(
  workspaceId: string,
  userId: string | null,
): Promise<WorkspaceSearchActor | null> {
  if (!userId) return null;
  const policy = await getActiveMemberPolicy(workspaceId, userId);
  if (!policy) return null;
  return { workspaceId, userId, permissions: policy.permissions, scope: policy.scope };
}

/** Whose permission an operation needs: undoing a move is a move, undoing a rejection reactivates. */
export const actionOf = (params: StoredParams): BulkOperationAction =>
  params.action === "undo" && params.sourceAction === "move" ? "move" : params.action;
