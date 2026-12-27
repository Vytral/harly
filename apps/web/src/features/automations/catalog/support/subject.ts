/** What the team steps need to know about the records they act on. Server only. */
import { createHash } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, db, jobHiringTeam, jobs, member } from "@harly/db";

export async function loadApplication(database: typeof db, workspaceId: string, applicationId: string) {
  const [row] = await database
    .select({
      id: applications.id,
      status: applications.status,
      ownerId: applications.ownerId,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      jobStatus: jobs.status,
      jobDeletedAt: jobs.deletedAt,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)));
  return row ?? null;
}

/** Deleted or anonymised: nothing may be said about them any more. */
export async function candidateGone(database: typeof db, workspaceId: string, candidateId: string) {
  const [row] = await database
    .select({ deletedAt: candidates.deletedAt, anonymizedAt: candidates.anonymizedAt })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, candidateId)));
  return !row || Boolean(row.deletedAt || row.anonymizedAt);
}

export async function hiringTeamOf(database: typeof db, workspaceId: string, jobId: string) {
  const rows = await database
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(and(eq(jobHiringTeam.workspaceId, workspaceId), eq(jobHiringTeam.jobId, jobId)))
    .orderBy(jobHiringTeam.userId);
  return rows.map((row) => row.userId);
}

/** Which of `userIds` are active members of this workspace. */
export async function activeMembersAmong(database: typeof db, workspaceId: string, userIds: readonly string[]) {
  if (userIds.length === 0) return [];
  const rows = await database
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, [...userIds]),
      ),
    );
  const active = new Set(rows.map((row) => row.userId));
  return userIds.filter((id) => active.has(id));
}

const quotesOfferTerms = (templates: string[]) =>
  templates.some((text) => /\{\{\s*offer_/.test(text));

/**
 * Who of `userIds` must not be sent `texts`: they repeat a private criterion or
 * its guidance, and the person may not read the criteria themselves (`jobs:view`),
 * or they quote the terms of an offer to someone who does not manage offers.
 * `templates` is the wording as written, before its variables are filled.
 */
export async function withheldFrom(
  database: typeof db,
  input: { workspaceId: string; jobId: string | null; userIds: readonly string[]; texts: string[]; templates: string[] },
): Promise<Set<string>> {
  const { privateTextMatcher } = await import("@/features/evaluations/private-text");
  const { actorHasPermission } = await import("../../runtime/workflow-permissions");
  const repeats = await privateTextMatcher(input.workspaceId, input.jobId ? [input.jobId] : null);
  const needed = [
    ...(repeats(...input.texts) ? (["jobs:view"] as const) : []),
    ...(quotesOfferTerms(input.templates) ? (["offers:manage"] as const) : []),
  ];
  const withheld = new Set<string>();
  for (const userId of input.userIds) {
    for (const permission of needed) {
      const allowed = await actorHasPermission(database, input.workspaceId, userId, permission);
      if (!allowed.ok) withheld.add(userId);
    }
  }
  return withheld;
}

/** The same id for every attempt at one step. */
export function idForEffect(effectKey: string): string {
  const hex = createHash("sha256").update(effectKey).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
