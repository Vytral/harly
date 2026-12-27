import "server-only";

import {
  and,
  count,
  eq,
  inArray,
  isNull,
  ne,
  not,
  sql,
} from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  aiConversationCandidates,
  aiConversations,
  aiEvaluations,
  applications,
  candidateDeletionJobs,
  candidateDemographics,
  candidateEmbeddings,
  candidateFiles,
  candidateMessages,
  candidateNotes,
  candidatePortalChallenges,
  candidatePortalCodes,
  candidatePortalCredentials,
  candidatePortalMagicLinks,
  candidatePortalNotifications,
  candidatePortalPasskeys,
  candidatePortalSessions,
  candidateReferrals,
  candidateTags,
  candidates,
  consentRecords,
  db,
  documentAssociations,
  documentRequestPackages,
  documentRequests,
  dsarRequests,
  evaluationJobs,
  interviews,
  jobs,
  jobStages,
  mailIdempotencyKeys,
  mailMessages,
  mailThreads,
  offers,
  poolEntries,
  savedSignatures,
  signatureRecipients,
  scorecards,
  tasks,
} from "@harly/db";

import { getActiveMemberPolicy } from "@/features/jobs/member-access";
import {
  candidateScopeSql,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { logAuditEvent } from "@/lib/audit-log";
import type { PersistedDomainEvent } from "@/server/events/emit";
import { persistTagEvent, publishRecordEvents } from "@/server/events/record-events";

import {
  conflictingFields,
  resolveMergedProfile,
  type MergeFieldChoices,
  type MergeFieldKey,
  type MergeProfile,
} from "./merge-fields";

/**
 * Merge a duplicate candidate into the one that survives.
 *
 * Everything the duplicate owns moves to the survivor in ONE transaction:
 * applications (with their offers, interviews, scorecards and evaluations),
 * notes, files, messages and mail threads, tags, tasks, consent and privacy
 * records, the portal account, pool entries, referrals and document
 * associations. The profile fields are combined, with a person's choice for
 * every field where both sides disagree.
 *
 * The duplicate stays as a trashed row that points at the survivor
 * (`merged_into_id`), so an old link to it redirects. Its identity fields are
 * wiped in the same transaction: a merged duplicate must not keep a second
 * copy of the person's data that an erasure request on the survivor would
 * miss. The survivor's consent records include the duplicate's, so proof of
 * consent is never lost.
 *
 * Needs `candidates:edit` and `candidates:delete` and both candidates inside
 * the actor's role scope; a role limited to some jobs cannot merge candidates
 * that also have applications outside them.
 */

export type MergeBlocker =
  | { code: "sameCandidate" }
  | { code: "anonymized" }
  | { code: "openPrivacyRequest" }
  | { code: "sameJob"; jobId: string; jobTitle: string }
  | { code: "outOfScope" };

export type MergeCandidateSummary = {
  id: string;
  fullName: string;
  email: string;
  applications: { id: string; jobTitle: string; stageName: string | null; status: string }[];
};

export type MergeMoveCounts = {
  applications: number;
  offers: number;
  interviews: number;
  scorecards: number;
  notes: number;
  files: number;
  messages: number;
  mailThreads: number;
  tags: number;
  tasks: number;
  consentRecords: number;
  privacyRequests: number;
  portal: number;
  poolEntries: number;
  referrals: number;
  documents: number;
};

export type MergeFieldConflict = {
  key: MergeFieldKey;
  keep: string;
  merge: string;
};

export type MergePreview = {
  survivor: MergeCandidateSummary;
  duplicate: MergeCandidateSummary;
  moves: MergeMoveCounts;
  conflicts: MergeFieldConflict[];
  blockers: MergeBlocker[];
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

const NOT_FOUND = "Candidate not found.";

async function requireMergeActor(
  workspaceId: string,
  actorUserId: string,
): Promise<WorkspaceSearchActor> {
  const policy = await getActiveMemberPolicy(workspaceId, actorUserId);
  if (
    !policy ||
    !policy.permissions.includes("candidates:edit") ||
    !policy.permissions.includes("candidates:delete")
  ) {
    throw ApiError.forbidden("Merging candidates needs permission to edit and delete candidates.");
  }
  return {
    workspaceId,
    userId: actorUserId,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

const PROFILE_COLUMNS = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  phone: candidates.phone,
  address: candidates.address,
  location: candidates.location,
  linkedinUrl: candidates.linkedinUrl,
  githubUrl: candidates.githubUrl,
  websiteUrl: candidates.websiteUrl,
  avatarUrl: candidates.avatarUrl,
  headline: candidates.headline,
  summary: candidates.summary,
  timezone: candidates.timezone,
  preferredEmailLocale: candidates.preferredEmailLocale,
  experienceYears: candidates.experienceYears,
  skills: candidates.skills,
  educationEntries: candidates.educationEntries,
  experienceEntries: candidates.experienceEntries,
  anonymizedAt: candidates.anonymizedAt,
};

type LoadedCandidate = MergeProfile & { id: string; anonymizedAt: Date | null };

/** Both candidates, live and inside the actor's scope, or a single "not found". */
async function loadPair(
  executor: Executor,
  actor: WorkspaceSearchActor,
  survivorId: string,
  duplicateId: string,
  lock: boolean,
): Promise<{ survivor: LoadedCandidate; duplicate: LoadedCandidate }> {
  const query = executor
    .select(PROFILE_COLUMNS)
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        inArray(candidates.id, [survivorId, duplicateId]),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
      ),
    )
    .orderBy(candidates.id);
  const rows = (lock ? await query.for("update") : await query) as LoadedCandidate[];
  const survivor = rows.find((row) => row.id === survivorId);
  const duplicate = rows.find((row) => row.id === duplicateId);
  if (!survivor || !duplicate) throw ApiError.notFound(NOT_FOUND);
  return { survivor, duplicate };
}

/**
 * The candidate's applications as the actor may see them: a role limited to
 * some jobs sees nothing about the others (the `outOfScope` blocker says that
 * a merge is not possible, without naming the jobs).
 */
async function summarise(
  executor: Executor,
  actor: WorkspaceSearchActor,
  candidate: LoadedCandidate,
): Promise<MergeCandidateSummary> {
  const rows = await executor
    .select({
      id: applications.id,
      jobTitle: jobs.title,
      stageName: jobStages.name,
      status: applications.status,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.candidateId, candidate.id),
        jobScopeSql(actor),
      ),
    )
    .orderBy(applications.appliedAt);
  return {
    id: candidate.id,
    fullName: `${candidate.firstName} ${candidate.lastName}`.trim(),
    email: candidate.email,
    applications: rows,
  };
}

async function findBlockers(
  executor: Executor,
  actor: WorkspaceSearchActor,
  pair: { survivor: LoadedCandidate; duplicate: LoadedCandidate },
): Promise<MergeBlocker[]> {
  const blockers: MergeBlocker[] = [];
  const ids = [pair.survivor.id, pair.duplicate.id];
  if (pair.survivor.anonymizedAt || pair.duplicate.anonymizedAt) {
    blockers.push({ code: "anonymized" });
  }

  const [openRequests, openDeletions] = await Promise.all([
    executor
      .select({ id: dsarRequests.id })
      .from(dsarRequests)
      .where(
        and(
          eq(dsarRequests.workspaceId, actor.workspaceId),
          inArray(dsarRequests.candidateId, ids),
          inArray(dsarRequests.status, ["pending", "processing", "blocked"]),
        ),
      )
      .limit(1),
    executor
      .select({ id: candidateDeletionJobs.id })
      .from(candidateDeletionJobs)
      .where(
        and(
          eq(candidateDeletionJobs.workspaceId, actor.workspaceId),
          inArray(candidateDeletionJobs.candidateId, ids),
          ne(candidateDeletionJobs.status, "completed"),
        ),
      )
      .limit(1),
  ]);
  if (openRequests.length > 0 || openDeletions.length > 0) {
    blockers.push({ code: "openPrivacyRequest" });
  }

  // Both applied to the same job and both are still in the running (or hired):
  // merging would leave one person twice on the same pipeline.
  const live = await executor
    .select({
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        inArray(applications.candidateId, ids),
        inArray(applications.status, ["active", "hired"]),
        // Jobs outside the actor's scope are never named; they block the merge as `outOfScope`.
        jobScopeSql(actor),
      ),
    );
  const survivorJobs = new Map(
    live.filter((row) => row.candidateId === pair.survivor.id).map((row) => [row.jobId, row.jobTitle]),
  );
  for (const row of live) {
    if (row.candidateId === pair.duplicate.id && survivorJobs.has(row.jobId)) {
      blockers.push({ code: "sameJob", jobId: row.jobId, jobTitle: row.jobTitle });
    }
  }

  // A role limited to some jobs may not move applications on other jobs.
  const outOfScope = jobScopeSql(actor);
  if (outOfScope) {
    const [hidden] = await executor
      .select({ total: count() })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(
        and(
          eq(applications.workspaceId, actor.workspaceId),
          inArray(applications.candidateId, ids),
          not(outOfScope),
        ),
      );
    if (Number(hidden?.total ?? 0) > 0) blockers.push({ code: "outOfScope" });
  }
  return blockers;
}

async function countMoves(
  executor: Executor,
  workspaceId: string,
  duplicateId: string,
): Promise<MergeMoveCounts> {
  const total = async (
    query: PromiseLike<{ total: number }[]>,
  ): Promise<number> => Number((await query)[0]?.total ?? 0);
  const where = <T extends { workspaceId: unknown; candidateId: unknown }>(table: T) =>
    and(
      eq(table.workspaceId as typeof candidates.workspaceId, workspaceId),
      eq(table.candidateId as typeof applications.candidateId, duplicateId),
    );
  const [
    appCount,
    offerCount,
    interviewCount,
    scorecardCount,
    noteCount,
    fileCount,
    messageCount,
    threadCount,
    tagCount,
    taskCount,
    consentCount,
    privacyCount,
    passkeyCount,
    portalNotificationCount,
    poolCount,
    referralCount,
    documentCount,
  ] = await Promise.all([
    total(executor.select({ total: count() }).from(applications).where(where(applications))),
    total(executor.select({ total: count() }).from(offers).where(where(offers))),
    total(executor.select({ total: count() }).from(interviews).where(where(interviews))),
    total(executor.select({ total: count() }).from(scorecards).where(where(scorecards))),
    total(executor.select({ total: count() }).from(candidateNotes).where(where(candidateNotes))),
    total(executor.select({ total: count() }).from(candidateFiles).where(where(candidateFiles))),
    total(executor.select({ total: count() }).from(candidateMessages).where(where(candidateMessages))),
    total(executor.select({ total: count() }).from(mailThreads).where(where(mailThreads))),
    total(executor.select({ total: count() }).from(candidateTags).where(where(candidateTags))),
    total(executor.select({ total: count() }).from(tasks).where(where(tasks))),
    total(executor.select({ total: count() }).from(consentRecords).where(where(consentRecords))),
    total(executor.select({ total: count() }).from(dsarRequests).where(where(dsarRequests))),
    total(executor.select({ total: count() }).from(candidatePortalPasskeys).where(where(candidatePortalPasskeys))),
    total(
      executor
        .select({ total: count() })
        .from(candidatePortalNotifications)
        .where(where(candidatePortalNotifications)),
    ),
    total(executor.select({ total: count() }).from(poolEntries).where(where(poolEntries))),
    total(executor.select({ total: count() }).from(candidateReferrals).where(where(candidateReferrals))),
    total(
      executor
        .select({ total: count() })
        .from(documentAssociations)
        .where(
          and(
            eq(documentAssociations.workspaceId, workspaceId),
            eq(documentAssociations.targetType, "candidate"),
            eq(documentAssociations.targetId, duplicateId),
          ),
        ),
    ),
  ]);
  return {
    applications: appCount,
    offers: offerCount,
    interviews: interviewCount,
    scorecards: scorecardCount,
    notes: noteCount,
    files: fileCount,
    messages: messageCount,
    mailThreads: threadCount,
    tags: tagCount,
    tasks: taskCount,
    consentRecords: consentCount,
    privacyRequests: privacyCount,
    portal: passkeyCount + portalNotificationCount,
    poolEntries: poolCount,
    referrals: referralCount,
    documents: documentCount,
  };
}

function display(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `${value.length}`;
  return String(value);
}

/** What a merge would move and decide, without changing anything. */
export async function previewCandidateMerge(input: {
  workspaceId: string;
  actorUserId: string;
  survivorId: string;
  duplicateId: string;
}): Promise<MergePreview> {
  const actor = await requireMergeActor(input.workspaceId, input.actorUserId);
  if (input.survivorId === input.duplicateId) {
    throw ApiError.unprocessable("Choose two different candidates.");
  }
  const pair = await loadPair(db, actor, input.survivorId, input.duplicateId, false);
  const [survivor, duplicate, moves, blockers] = await Promise.all([
    summarise(db, actor, pair.survivor),
    summarise(db, actor, pair.duplicate),
    countMoves(db, input.workspaceId, pair.duplicate.id),
    findBlockers(db, actor, pair),
  ]);
  const conflicts = conflictingFields(pair.survivor, pair.duplicate).map((key) => ({
    key,
    keep: display(pair.survivor[key]),
    merge: display(pair.duplicate[key]),
  }));
  return { survivor, duplicate, moves, conflicts, blockers };
}

/**
 * Merge `duplicateId` into `survivorId`. Throws a conflict naming the reason
 * when the merge is not allowed; nothing changes then.
 */
export async function mergeCandidates(input: {
  workspaceId: string;
  actorUserId: string;
  survivorId: string;
  duplicateId: string;
  fieldChoices?: MergeFieldChoices;
}): Promise<{ survivorId: string; moved: MergeMoveCounts }> {
  const actor = await requireMergeActor(input.workspaceId, input.actorUserId);
  if (input.survivorId === input.duplicateId) {
    throw ApiError.unprocessable("Choose two different candidates.");
  }
  const workspaceId = input.workspaceId;
  const survivorId = input.survivorId;
  const duplicateId = input.duplicateId;

  const tagEvents: PersistedDomainEvent[] = [];
  const result = await db.transaction(async (tx) => {
    const pair = await loadPair(tx, actor, survivorId, duplicateId, true);
    // Keep applications still while the checks run, so a new application for
    // either candidate waits for the merge instead of slipping past it.
    await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          inArray(applications.candidateId, [survivorId, duplicateId]),
        ),
      )
      .for("update");

    const blockers = await findBlockers(tx, actor, pair);
    if (blockers.length > 0) {
      throw ApiError.conflict(blockerMessage(blockers[0]!));
    }
    const moved = await countMoves(tx, workspaceId, duplicateId);
    const now = new Date();

    // Applications and the records that reference them by (application,
    // candidate, job) change candidate in one statement: their composite
    // foreign keys are checked at the end of it, never in between.
    await tx.execute(sql`
      with moved_applications as (
        update applications set candidate_id = ${survivorId}, updated_at = ${now.toISOString()}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      ), moved_offers as (
        update offers set candidate_id = ${survivorId}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      ), moved_interviews as (
        update interviews set candidate_id = ${survivorId}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      )
      select
        (select count(*) from moved_applications) as applications,
        (select count(*) from moved_offers) as offers,
        (select count(*) from moved_interviews) as interviews
    `);

    // Rows that simply change owner.
    await tx.update(scorecards).set({ candidateId: survivorId }).where(and(eq(scorecards.workspaceId, workspaceId), eq(scorecards.candidateId, duplicateId)));
    await tx.update(aiEvaluations).set({ candidateId: survivorId }).where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.candidateId, duplicateId)));
    await tx.update(evaluationJobs).set({ candidateId: survivorId }).where(and(eq(evaluationJobs.workspaceId, workspaceId), eq(evaluationJobs.candidateId, duplicateId)));
    await tx.update(candidateNotes).set({ candidateId: survivorId }).where(and(eq(candidateNotes.workspaceId, workspaceId), eq(candidateNotes.candidateId, duplicateId)));
    await tx.update(candidateFiles).set({ candidateId: survivorId }).where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, duplicateId)));
    await tx.update(candidateMessages).set({ candidateId: survivorId }).where(and(eq(candidateMessages.workspaceId, workspaceId), eq(candidateMessages.candidateId, duplicateId)));
    await tx.update(mailThreads).set({ candidateId: survivorId }).where(and(eq(mailThreads.workspaceId, workspaceId), eq(mailThreads.candidateId, duplicateId)));
    await tx.update(mailMessages).set({ candidateId: survivorId }).where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.candidateId, duplicateId)));
    await tx.update(mailIdempotencyKeys).set({ candidateId: survivorId }).where(and(eq(mailIdempotencyKeys.workspaceId, workspaceId), eq(mailIdempotencyKeys.candidateId, duplicateId)));
    await tx.update(tasks).set({ candidateId: survivorId }).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.candidateId, duplicateId)));
    await tx.update(documentRequests).set({ candidateId: survivorId }).where(and(eq(documentRequests.workspaceId, workspaceId), eq(documentRequests.candidateId, duplicateId)));
    await tx.update(documentRequestPackages).set({ candidateId: survivorId }).where(and(eq(documentRequestPackages.workspaceId, workspaceId), eq(documentRequestPackages.candidateId, duplicateId)));
    // Consent and privacy history is evidence: it moves, never disappears.
    await tx.update(consentRecords).set({ candidateId: survivorId }).where(and(eq(consentRecords.workspaceId, workspaceId), eq(consentRecords.candidateId, duplicateId)));
    await tx.update(dsarRequests).set({ candidateId: survivorId }).where(and(eq(dsarRequests.workspaceId, workspaceId), eq(dsarRequests.candidateId, duplicateId)));
    await tx.update(aiConversations).set({ candidateId: survivorId }).where(and(eq(aiConversations.workspaceId, workspaceId), eq(aiConversations.candidateId, duplicateId)));
    await tx
      .update(documentAssociations)
      .set({ targetId: survivorId })
      .where(
        and(
          eq(documentAssociations.workspaceId, workspaceId),
          eq(documentAssociations.targetType, "candidate"),
          eq(documentAssociations.targetId, duplicateId),
          // The survivor already holds the document: keep one association.
          sql`not exists (select 1 from document_associations kept where kept.document_id = ${documentAssociations.documentId} and kept.target_type = 'candidate' and kept.target_id = ${survivorId})`,
        ),
      );
    await tx
      .delete(documentAssociations)
      .where(
        and(
          eq(documentAssociations.workspaceId, workspaceId),
          eq(documentAssociations.targetType, "candidate"),
          eq(documentAssociations.targetId, duplicateId),
        ),
      );
    await tx
      .update(savedSignatures)
      .set({ ownerId: survivorId })
      .where(
        and(
          eq(savedSignatures.workspaceId, workspaceId),
          eq(savedSignatures.ownerType, "candidate"),
          eq(savedSignatures.ownerId, duplicateId),
        ),
      );
    // Signature recipients record which candidate they were created for. The
    // survivor now owns the offer, so the portal must see its signer as theirs.
    // The provider's own copy (DocuSeal external_id) cannot change; the portal
    // follows the merge pointer for that (see resolveMergedCandidateId).
    await tx
      .update(signatureRecipients)
      .set({ clientUserId: survivorId })
      .where(
        and(
          eq(signatureRecipients.workspaceId, workspaceId),
          eq(signatureRecipients.clientUserId, duplicateId),
        ),
      );
    // The duplicate's own timeline becomes part of the survivor's.
    await tx
      .update(activityEvents)
      .set({ entityId: survivorId })
      .where(
        and(
          eq(activityEvents.workspaceId, workspaceId),
          eq(activityEvents.entityType, "candidate"),
          eq(activityEvents.entityId, duplicateId),
        ),
      );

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
      tagEvents.push(await persistTagEvent(tx, "candidate.tag_added", { workspaceId, actorId: input.actorUserId, candidateId: survivorId, tagId: tag.id }));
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

    await tx.execute(sql`
      delete from ai_conversation_candidates dup using ai_conversation_candidates kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.conversation_id = kept.conversation_id
    `);
    await tx.update(aiConversationCandidates).set({ candidateId: survivorId }).where(eq(aiConversationCandidates.candidateId, duplicateId));

    // Self-reported demographics and the embedding follow the profile that
    // survives; the duplicate's copy is dropped when the survivor has its own.
    await tx.execute(sql`
      delete from candidate_demographics dup using candidate_demographics kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
    `);
    await tx.update(candidateDemographics).set({ candidateId: survivorId }).where(and(eq(candidateDemographics.workspaceId, workspaceId), eq(candidateDemographics.candidateId, duplicateId)));
    await tx.delete(candidateEmbeddings).where(and(eq(candidateEmbeddings.workspaceId, workspaceId), eq(candidateEmbeddings.candidateId, duplicateId)));

    // Portal account: passkeys and notifications move; a password stays the
    // survivor's when it has one. Sign-in sessions, codes and pending
    // challenges are short-lived secrets for the duplicate's identity: dropped.
    await tx.update(candidatePortalPasskeys).set({ candidateId: survivorId }).where(and(eq(candidatePortalPasskeys.workspaceId, workspaceId), eq(candidatePortalPasskeys.candidateId, duplicateId)));
    await tx.update(candidatePortalNotifications).set({ candidateId: survivorId }).where(and(eq(candidatePortalNotifications.workspaceId, workspaceId), eq(candidatePortalNotifications.candidateId, duplicateId)));
    await tx.execute(sql`
      delete from candidate_portal_credentials dup using candidate_portal_credentials kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
    `);
    await tx.update(candidatePortalCredentials).set({ candidateId: survivorId }).where(and(eq(candidatePortalCredentials.workspaceId, workspaceId), eq(candidatePortalCredentials.candidateId, duplicateId)));
    await tx.delete(candidatePortalSessions).where(and(eq(candidatePortalSessions.workspaceId, workspaceId), eq(candidatePortalSessions.candidateId, duplicateId)));
    await tx.delete(candidatePortalCodes).where(and(eq(candidatePortalCodes.workspaceId, workspaceId), eq(candidatePortalCodes.candidateId, duplicateId)));
    await tx.delete(candidatePortalChallenges).where(eq(candidatePortalChallenges.candidateId, duplicateId));
    await tx.delete(candidatePortalMagicLinks).where(and(eq(candidatePortalMagicLinks.workspaceId, workspaceId), sql`lower(${candidatePortalMagicLinks.email}) = lower(${pair.duplicate.email})`));

    // Profile. The duplicate's identity is wiped first: its email must be free
    // before the survivor can take it.
    const duplicateName = `${pair.duplicate.firstName} ${pair.duplicate.lastName}`.trim();
    await tx
      .update(candidates)
      .set({
        firstName: "Merged",
        lastName: "duplicate",
        email: `merged-${duplicateId}@merged.invalid`,
        phone: null,
        address: null,
        location: null,
        linkedinUrl: null,
        githubUrl: null,
        websiteUrl: null,
        avatarUrl: null,
        headline: null,
        summary: null,
        timezone: null,
        preferredEmailLocale: null,
        experienceYears: null,
        skills: [],
        educationEntries: [],
        experienceEntries: [],
        deletedAt: now,
        mergedIntoId: survivorId,
        mergedAt: now,
      })
      .where(eq(candidates.id, duplicateId));

    const profile = resolveMergedProfile(pair.survivor, pair.duplicate, input.fieldChoices);
    await tx
      .update(candidates)
      .set({
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone,
        address: profile.address,
        location: profile.location,
        linkedinUrl: profile.linkedinUrl,
        githubUrl: profile.githubUrl,
        websiteUrl: profile.websiteUrl,
        avatarUrl: profile.avatarUrl,
        headline: profile.headline,
        summary: profile.summary,
        timezone: profile.timezone,
        preferredEmailLocale: profile.preferredEmailLocale as typeof candidates.$inferInsert.preferredEmailLocale,
        experienceYears: profile.experienceYears,
        skills: profile.skills,
        educationEntries: profile.educationEntries as typeof candidates.$inferInsert.educationEntries,
        experienceEntries: profile.experienceEntries as typeof candidates.$inferInsert.experienceEntries,
        updatedAt: now,
      })
      .where(eq(candidates.id, survivorId));

    // Anything that merged into the duplicate earlier now points at the survivor.
    await tx
      .update(candidates)
      .set({ mergedIntoId: survivorId })
      .where(
        and(eq(candidates.workspaceId, workspaceId), eq(candidates.mergedIntoId, duplicateId)),
      );

    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: input.actorUserId,
      entityType: "candidate",
      entityId: survivorId,
      type: "candidate.merged",
      metadata: {
        mergedCandidateId: duplicateId,
        mergedCandidateName: duplicateName,
        moved: { ...moved },
      },
    });

    return { moved };
  });

  await publishRecordEvents(tagEvents);
  const audit = {
    workspaceId,
    actorId: input.actorUserId,
    resourceType: "candidate",
  } as const;
  await Promise.all([
    logAuditEvent({
      ...audit,
      action: "candidate.merged",
      resourceId: survivorId,
      metadata: { mergedCandidateId: duplicateId, moved: { ...result.moved } },
    }),
    logAuditEvent({
      ...audit,
      action: "candidate.merged_into",
      resourceId: duplicateId,
      metadata: { survivorId },
    }),
  ]);

  return { survivorId, moved: result.moved };
}

/** Why a merge was refused, in words for the person merging. */
export function blockerMessage(blocker: MergeBlocker): string {
  switch (blocker.code) {
    case "sameCandidate":
      return "Choose two different candidates.";
    case "anonymized":
      return "A candidate whose data was already anonymized cannot be merged.";
    case "openPrivacyRequest":
      return "One of these candidates has an open privacy request. Finish it before merging.";
    case "sameJob":
      return `Both candidates have an application in progress for ${blocker.jobTitle}. Reject or withdraw one of them first.`;
    case "outOfScope":
      return "One of these candidates has applications on jobs you cannot access, so you cannot merge them.";
  }
}

export { resolveMergedCandidateId } from "./merged-pointer";
