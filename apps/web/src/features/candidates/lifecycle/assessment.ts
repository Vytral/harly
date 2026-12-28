import { tableSection } from "./access-section";
import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import {
  candidateNotes,
  candidateReferrals,
  candidateTags,
  db,
  interviews,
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
      accessExport: handled,
    },
    scorecards: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("scorecards_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
      accessExport: handled,
    },
    candidate_tags: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_tags_candidate_id_candidates_id_fk"),
      export: excluded("the team's own labels; authorized exports keep them"),
      accessExport: handled,
    },
    tasks: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded(INTERNAL),
      accessExport: handled,
    },
    candidate_referrals: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("candidate_referrals_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
      accessExport: handled,
    },
    pool_entries: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("pool_entries_candidate_id_candidates_id_fk"),
      export: excluded(INTERNAL),
      accessExport: handled,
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
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds } = context;
    const own = <T extends typeof candidateNotes | typeof scorecards | typeof candidateTags | typeof candidateReferrals | typeof poolEntries>(table: T) =>
      and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId));
    return [
      tableSection(context, "notes", {
        table: candidateNotes,
        where: own(candidateNotes),
      }),
      tableSection(context, "scorecards", { table: scorecards, where: own(scorecards) }),
      tableSection(context, "tags", {
        table: candidateTags,
        where: own(candidateTags),
      }),
      tableSection(context, "tasks", {
        table: tasks,
        where: and(
          eq(tasks.workspaceId, workspaceId),
          or(
            eq(tasks.candidateId, candidateId),
            inArray(tasks.applicationId, applicationIds),
            inArray(
              tasks.interviewId,
              db.select({ id: interviews.id }).from(interviews).where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.candidateId, candidateId))),
            ),
          ),
        ),
      }),
      tableSection(context, "referrals", { table: candidateReferrals, where: own(candidateReferrals) }),
      tableSection(context, "talentPool", { table: poolEntries, where: own(poolEntries) }),
    ];
  },
};
