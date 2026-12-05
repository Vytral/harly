import "server-only";

import { and, eq, isNull, or } from "drizzle-orm";

import { candidateDuplicateDismissals, candidates, db } from "@harly/db";

import { candidateScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { orderedPair } from "@/features/candidates/duplicate-signals";
import { logAuditEvent } from "@/lib/audit-log";

export type DismissedDuplicate = {
  candidateId: string;
  fullName: string;
  email: string;
};

async function bothExist(workspaceId: string, candidateId: string, otherId: string) {
  const rows = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        or(eq(candidates.id, candidateId), eq(candidates.id, otherId)),
      ),
    );
  return rows.length === 2;
}

/**
 * Record that two candidates are different people, so the detector never
 * suggests the pair again. Callers check permission and role scope for both
 * candidates first. Returns false when either candidate is missing.
 */
export async function dismissDuplicatePair(input: {
  workspaceId: string;
  actorId: string;
  candidateId: string;
  otherCandidateId: string;
}): Promise<boolean> {
  if (input.candidateId === input.otherCandidateId) return false;
  if (!(await bothExist(input.workspaceId, input.candidateId, input.otherCandidateId))) return false;
  const [a, b] = orderedPair(input.candidateId, input.otherCandidateId);
  const inserted = await db
    .insert(candidateDuplicateDismissals)
    .values({
      workspaceId: input.workspaceId,
      candidateAId: a,
      candidateBId: b,
      dismissedById: input.actorId,
    })
    .onConflictDoNothing()
    .returning({ id: candidateDuplicateDismissals.id });
  if (inserted.length > 0) {
    await logAuditEvent({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: "candidate.duplicate_dismissed",
      resourceType: "candidate",
      resourceId: input.candidateId,
      metadata: { otherCandidateId: input.otherCandidateId },
    });
  }
  return true;
}

/** Undo `dismissDuplicatePair`: the pair may be suggested again. */
export async function restoreDuplicatePair(input: {
  workspaceId: string;
  actorId: string;
  candidateId: string;
  otherCandidateId: string;
}): Promise<void> {
  const [a, b] = orderedPair(input.candidateId, input.otherCandidateId);
  const removed = await db
    .delete(candidateDuplicateDismissals)
    .where(
      and(
        eq(candidateDuplicateDismissals.workspaceId, input.workspaceId),
        eq(candidateDuplicateDismissals.candidateAId, a),
        eq(candidateDuplicateDismissals.candidateBId, b),
      ),
    )
    .returning({ id: candidateDuplicateDismissals.id });
  if (removed.length > 0) {
    await logAuditEvent({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: "candidate.duplicate_restored",
      resourceType: "candidate",
      resourceId: input.candidateId,
      metadata: { otherCandidateId: input.otherCandidateId },
    });
  }
}

/**
 * Candidates this one was marked "not a duplicate" of, limited to the ones the
 * caller's role scope allows.
 */
export async function listDismissedDuplicates(
  candidateId: string,
  workspaceId: string,
): Promise<DismissedDuplicate[]> {
  const actor = await resolveSearchActor();
  if (actor.workspaceId !== workspaceId) return [];

  const pairs = await db
    .select({
      a: candidateDuplicateDismissals.candidateAId,
      b: candidateDuplicateDismissals.candidateBId,
    })
    .from(candidateDuplicateDismissals)
    .where(
      and(
        eq(candidateDuplicateDismissals.workspaceId, workspaceId),
        or(
          eq(candidateDuplicateDismissals.candidateAId, candidateId),
          eq(candidateDuplicateDismissals.candidateBId, candidateId),
        ),
      ),
    );
  const otherIds = pairs.map((pair) => (pair.a === candidateId ? pair.b : pair.a));
  if (otherIds.length === 0) return [];

  const rows = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
        or(...otherIds.map((id) => eq(candidates.id, id))),
      ),
    )
    .limit(20);
  return rows.map((row) => ({
    candidateId: row.id,
    fullName: `${row.firstName} ${row.lastName}`,
    email: row.email,
  }));
}
