import "server-only";

import { and, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";

import { candidates, db, talentConsents } from "@harly/db";

import type { PoolConsent } from "./url-filters";

const theirs = (workspaceId: string, candidateId: AnyColumn) =>
  sql`${talentConsents.workspaceId} = ${workspaceId} and ${talentConsents.candidateId} = ${candidateId}`;

const asked = (workspaceId: string, candidateId: AnyColumn) =>
  sql`exists (select 1 from ${talentConsents} where ${theirs(workspaceId, candidateId)})`;

const current = (workspaceId: string, candidateId: AnyColumn) =>
  sql`exists (select 1 from ${talentConsents} where ${theirs(workspaceId, candidateId)} and ${talentConsents.withdrawnAt} is null and ${talentConsents.supersededAt} is null and ${talentConsents.expiresAt} > now())`;

export function consentSql(workspaceId: string, candidateId: AnyColumn, state: PoolConsent): SQL {
  if (state === "live") return current(workspaceId, candidateId);
  if (state === "none") return sql`not ${asked(workspaceId, candidateId)}`;
  return sql`(${asked(workspaceId, candidateId)} and not ${current(workspaceId, candidateId)})`;
}

/**
 * Of these people, those whose consent to be contacted about future roles
 * expired or was withdrawn. Someone who was never asked is not among them.
 */
export async function consentEndedAmong(workspaceId: string, candidateIds: string[]): Promise<Set<string>> {
  if (candidateIds.length === 0) return new Set();
  const rows = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(inArray(candidates.id, candidateIds), consentSql(workspaceId, candidates.id, "ended")));
  return new Set(rows.map((row) => row.id));
}

/**
 * Who a bulk email leaves out over consent: it expired or was withdrawn, and
 * nothing they applied to is still active. While an application is active, the
 * email is about that application and not about future roles.
 */
export async function consentEndedWithoutActive(
  workspaceId: string,
  candidateIds: string[],
  theirApplications: { candidateId: string; status: string }[],
): Promise<Set<string>> {
  const active = new Set(theirApplications.flatMap((row) => (row.status === "active" ? [row.candidateId] : [])));
  return consentEndedAmong(workspaceId, candidateIds.filter((id) => !active.has(id)));
}
