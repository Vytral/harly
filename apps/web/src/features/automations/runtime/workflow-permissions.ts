import "server-only";

import type { db } from "@harly/db";

import { isUnrestrictedScope } from "@/features/search/scope";
import { actorCanAccess, resolveActorAccess } from "@/features/workspaces/actor-access";
import type { Permission } from "@/features/workspaces/permissions";

/**
 * Runtime-only actor check without importing session/auth configuration. The
 * single source of truth for "may this workflow actor still do X": the actor
 * must be an active member and hold the permission.
 */
export async function actorHasPermission(
  database: typeof db,
  workspaceId: string,
  actorUserId: string,
  permission: string,
): Promise<{ ok: boolean; reason?: string }> {
  // Suspended and deactivated members keep their role row but must not act.
  const access = await resolveActorAccess(workspaceId, actorUserId, database);
  if (!access) {
    return { ok: false, reason: "Workflow creator no longer has access to this workspace." };
  }
  return access.permissions.includes(permission as Permission)
    ? { ok: true }
    : { ok: false, reason: `Workflow creator lacks the \`${permission}\` permission.` };
}

/** The records an action refers to; any may be absent. */
export type WorkflowRecordIds = {
  applicationId?: string | null;
  candidateId?: string | null;
  jobId?: string | null;
  interviewId?: string | null;
  offerId?: string | null;
};

const RECORD_FIELDS = [
  ["jobId", "job"],
  ["applicationId", "application"],
  ["candidateId", "candidate"],
  ["interviewId", "interview"],
  ["offerId", "offer"],
] as const;

/** Record ids a handler config names at its top level (`applicationId`, ...). */
export function recordIdsFromConfig(config: unknown): WorkflowRecordIds {
  if (!config || typeof config !== "object") return {};
  const source = config as Record<string, unknown>;
  const ids: WorkflowRecordIds = {};
  for (const [field] of RECORD_FIELDS) {
    const value = source[field];
    if (typeof value === "string" && value.trim()) ids[field] = value;
  }
  return ids;
}

/**
 * Role-scope check for an automation acting on records, run as the workflow
 * creator. Mirrors the dashboard guards (`requireJobPermission` and friends):
 * a role limited by department, region or assignment may not act on, or be
 * told about, records outside that limit. One check for every action, v1 and
 * v2, so no handler can forget it. A record that is missing and one that is out
 * of scope read the same.
 */
export async function actorCanActOnRecords(
  database: typeof db,
  workspaceId: string,
  actorUserId: string,
  ids: WorkflowRecordIds,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const access = await resolveActorAccess(workspaceId, actorUserId, database);
  if (!access) {
    return { ok: false, reason: "Workflow creator no longer has workspace access." };
  }
  if (isUnrestrictedScope(access.scope)) return { ok: true };
  for (const [field, resource] of RECORD_FIELDS) {
    const id = ids[field];
    if (!id) continue;
    if (!(await actorCanAccess(access, resource, id, database))) {
      return {
        ok: false,
        reason: `Workflow creator's role is not allowed to act on this ${resource}.`,
      };
    }
  }
  return { ok: true };
}

/**
 * Job-scope check for an automation acting on an application, run as the
 * workflow creator. Kept for the transition core, which asks per application.
 */
export async function actorCanActOnApplication(
  database: typeof db,
  workspaceId: string,
  actorUserId: string,
  applicationId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return actorCanActOnRecords(database, workspaceId, actorUserId, { applicationId });
}
