import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import {
  candidateNotes,
  candidateReferrals,
  candidateTags,
  db,
  poolEntries,
  scorecards,
  tasks,
} from "@harly/db";

import { persistTagEvent } from "@/server/events/record-events";

import { cascade, excluded, handled,
  byRetention, type CandidateLifecycle } from "./contract";

const INTERNAL = "written by the team about the candidate, not exported";

/** What the team records about a candidate: notes, scorecards, tags, tasks, referrals, pool. */
export const assessmentLifecycle: CandidateLifecycle = {
  domain: "assessment",
  tables: {
    candidate_notes: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_notes_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
    },
    scorecards: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("scorecards_candidate_id_candidates_id_fk"),
      export: handled,
    },
    candidate_tags: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_tags_candidate_id_candidates_id_fk"),
      export: handled,
    },
    tasks: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded(INTERNAL),
    },
    candidate_referrals: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_referrals_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
    },
    pool_entries: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("pool_entries_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId, now, actorId, events }) {
    await tx.update(scorecards).set({ candidateId: survivorId }).where(and(eq(scorecards.workspaceId, workspaceId), eq(scorecards.candidateId, duplicateId)));
    await tx.update(candidateNotes).set({ candidateId: survivorId }).where(and(eq(candidateNotes.workspaceId, workspaceId), eq(candidateNotes.candidateId, duplicateId)));
    await tx.update(tasks).set({ candidateId: survivorId }).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.candidateId, duplicateId)));

    // Rows with one-per-candidate or one-per-label rules: keep the survivor's
    // and move only what it does not already have.
    await tx.execute(sql`
      delete from candidate_tags dup using candidate_tags kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and lower(dup.label) = lower(kept.label)
    `);
    // For automations these are tags the survivor gained.
    const movedTags = await tx.update(candidateTags).set({ candidateId: survivorId }).where(and(eq(candidateTags.workspaceId, workspaceId), eq(candidateTags.candidateId, duplicateId))).returning({ id: candidateTags.id });
    for (const tag of movedTags) {
      events.push(await persistTagEvent(tx, "candidate.tag_added", { workspaceId, actorId, candidateId: survivorId, tagId: tag.id }));
    }

    await tx.execute(sql`
      delete from candidate_referrals dup using candidate_referrals kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.referred_by_id = kept.referred_by_id
        and coalesce(dup.job_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(kept.job_id, '00000000-0000-0000-0000-000000000000'::uuid)
    `);
    await tx.update(candidateReferrals).set({ candidateId: survivorId }).where(and(eq(candidateReferrals.workspaceId, workspaceId), eq(candidateReferrals.candidateId, duplicateId)));

    // A candidate sits in the talent pool once: the duplicate's open entry is
    // closed when the survivor already has one.
    await tx.execute(sql`
      update pool_entries set removed_at = ${now.toISOString()}
      where workspace_id = ${workspaceId} and candidate_id = ${duplicateId} and removed_at is null
        and exists (select 1 from pool_entries kept where kept.workspace_id = ${workspaceId} and kept.candidate_id = ${survivorId} and kept.removed_at is null)
    `);
    await tx.update(poolEntries).set({ candidateId: survivorId }).where(and(eq(poolEntries.workspaceId, workspaceId), eq(poolEntries.candidateId, duplicateId)));
  },
  async erase({ tx, workspaceId, candidateId, applicationIds, records }) {
    const taskIds = records.tasks.map((row) => row.id);
    await tx.delete(tasks).where(
      and(
        eq(tasks.workspaceId, workspaceId),
        or(
          eq(tasks.candidateId, candidateId),
          applicationIds.length > 0 ? inArray(tasks.applicationId, applicationIds) : undefined,
          taskIds.length > 0 ? inArray(tasks.id, taskIds) : undefined,
        ),
      ),
    );
  },
  async export({ workspaceId, candidateId }) {
    const [tags, cards] = await Promise.all([
      db
        .select({ label: candidateTags.label, createdAt: candidateTags.createdAt })
        .from(candidateTags)
        .where(and(eq(candidateTags.workspaceId, workspaceId), eq(candidateTags.candidateId, candidateId)))
        .orderBy(asc(candidateTags.label)),
      db
        .select({
          applicationId: scorecards.applicationId,
          stage: scorecards.stageName,
          result: scorecards.rating,
          criteria: scorecards.criteria,
          createdAt: scorecards.createdAt,
        })
        .from(scorecards)
        .where(and(eq(scorecards.workspaceId, workspaceId), eq(scorecards.candidateId, candidateId)))
        .orderBy(asc(scorecards.createdAt), asc(scorecards.id)),
    ]);
    return {
      tags,
      // Criterion names and results only: no comments, notes or names.
      scorecards: cards.map(({ criteria, ...card }) => ({
        ...card,
        reviewer: "team member",
        criteria: (Array.isArray(criteria) ? criteria : []).map((criterion) => {
          const { label, score, rating } = (criterion ?? {}) as {
            label?: unknown;
            score?: unknown;
            rating?: unknown;
          };
          return {
            label: typeof label === "string" ? label : null,
            score: typeof score === "number" ? score : typeof rating === "number" ? rating : null,
          };
        }),
      })),
    };
  },
};
