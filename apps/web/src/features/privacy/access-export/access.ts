import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import {
  applications,
  candidateReferrals,
  candidates,
  db,
  interviews,
  jobs,
  offers,
  poolEntries,
  scorecards,
  tasks,
} from "@harly/db";

import { getDocumentAccessForUser } from "@/features/documents/access";
import { candidateDocumentIds } from "@/features/candidates/lifecycle/context";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { scorecardVisibilitySql } from "@/features/scorecards/visibility";
import { isUnrestrictedScope, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { getWorkspaceContext, type WorkspaceContext } from "@/features/workspaces/context";
import type { Permission } from "@/features/workspaces/permissions";
import { getRolePolicy } from "@/features/workspaces/permissions-server";
import { isUuid } from "@/lib/is-uuid";

export const ACCESS_EXPORT_PERMISSION: Permission = "dsar:export";

/**
 * Everything the export reads. A member missing one of these would hand over
 * part of the data as if it were all of it, so they cannot export at all.
 */
const READS: Permission[] = [ACCESS_EXPORT_PERMISSION, "candidates:view", "jobs:view", "tasks:read", "documents:read"];
const OFFER_READS: Permission[] = ["offers:manage", "offers:decide", "offers:approve"];

export type AccessExportRefusal =
  /** No such candidate here, or no right to ask: the two read the same. */
  | { reason: "not_found" }
  | { reason: "merged"; survivorId: string }
  | { reason: "deleted" }
  /** Part of the data is out of this member's reach. */
  | { reason: "permission" | "scope" | "documents" | "feedback" };

/** A refusal as the audit log records it, and the answer the member gets. */
export type AccessExportRefused = {
  ok: false;
  refusal: AccessExportRefusal;
  cause: string;
  context: WorkspaceContext;
};

export type AccessExportAccess = {
  context: WorkspaceContext;
  actor: WorkspaceSearchActor;
  candidate: typeof candidates.$inferSelect;
  applications: (typeof applications.$inferSelect)[];
};

export async function authorizeAccessExport(
  candidateId: string,
): Promise<({ ok: true } & AccessExportAccess) | AccessExportRefused> {
  const context = await getWorkspaceContext();
  const workspaceId = context.organization.id;
  const policy = await getRolePolicy(workspaceId, context.roleKey);
  const actor: WorkspaceSearchActor = {
    workspaceId,
    userId: context.user.id,
    permissions: policy.permissions,
    scope: policy.scope,
  };
  const refuse = (refusal: AccessExportRefusal, cause: string = refusal.reason): AccessExportRefused => ({
    ok: false,
    refusal,
    cause,
    context,
  });
  const holds = (permission: Permission) => policy.permissions.includes(permission);
  if (!holds(ACCESS_EXPORT_PERMISSION)) return refuse({ reason: "not_found" }, "no_permission");
  if (!isUuid(candidateId)) return refuse({ reason: "not_found" });

  const [candidate] = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)));
  if (!candidate) return refuse({ reason: "not_found" });
  const rows = await db
    .select()
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)));
  const applicationIds = rows.map((row) => row.id);

  if (!isUnrestrictedScope(actor.scope) && !(await seesAllJobs(actor, candidateId, applicationIds))) {
    return refuse({ reason: "scope" });
  }
  if (candidate.mergedIntoId) return refuse({ reason: "merged", survivorId: candidate.mergedIntoId });
  if (candidate.deletedAt) return refuse({ reason: "deleted" });

  if (!READS.every(holds)) return refuse({ reason: "permission" });
  const [offer] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.workspaceId, workspaceId), eq(offers.candidateId, candidateId)))
    .limit(1);
  if (offer && !OFFER_READS.some(holds)) return refuse({ reason: "permission" });

  for (const documentId of await candidateDocumentIds(db, { workspaceId, candidateId }, applicationIds)) {
    const access = await getDocumentAccessForUser({
      documentId,
      workspaceId,
      userId: context.user.id,
      roleKey: context.roleKey,
    });
    if (!access) return refuse({ reason: "documents" });
  }

  if (await owesFeedback(actor, candidateId, applicationIds)) return refuse({ reason: "feedback" });

  return { ok: true, context, actor, candidate, applications: rows };
}

/** Every job the candidate's records name must be inside the role's scope. */
async function seesAllJobs(actor: WorkspaceSearchActor, candidateId: string, applicationIds: string[]) {
  if (applicationIds.length === 0) return false;
  const { workspaceId } = actor;
  const named = await db.execute(sql`
    select "job_id" from ${applications} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
    union select "job_id" from ${interviews} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
    union select "job_id" from ${offers} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
    union select "job_id" from ${candidateReferrals} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
    union select "job_id" from ${poolEntries} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
    union select "job_id" from ${tasks} where "workspace_id" = ${workspaceId} and "candidate_id" = ${candidateId}
  `);
  const jobIds = (named as unknown as { job_id: string | null }[]).flatMap((row) => (row.job_id ? [row.job_id] : []));
  const visible = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, jobIds), jobScopeSql(actor)));
  return visible.length === new Set(jobIds).size;
}

/** Blind feedback: nothing of others' opinions while this member's is still due. */
async function owesFeedback(actor: WorkspaceSearchActor, candidateId: string, applicationIds: string[]) {
  if ((await hiddenScoreApplicationIds(actor, applicationIds)).size > 0) return true;
  const visibility = await scorecardVisibilitySql(actor);
  if (!visibility) return false;
  const theirs = and(eq(scorecards.workspaceId, actor.workspaceId), eq(scorecards.candidateId, candidateId));
  const [all, seen] = await Promise.all([
    db.$count(scorecards, theirs),
    db.$count(scorecards, and(theirs, visibility)),
  ]);
  return seen < all;
}
