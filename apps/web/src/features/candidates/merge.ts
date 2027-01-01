import "server-only";

import {
  and,
  count,
  eq,
  inArray,
  isNull,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  applications,
  bulkOperationItems,
  bulkOperations,
  candidateDeletionJobs,
  candidateFiles,
  candidateLinks,
  candidateMessages,
  candidateNotes,
  candidatePortalCredentials,
  candidatePortalNotifications,
  candidatePortalPasskeys,
  candidatePortalSessions,
  candidateReferrals,
  candidateTags,
  candidates,
  consentRecords,
  db,
  documentAssociations,
  documentLegalHolds,
  dsarRequests,
  interviewInvitations,
  interviews,
  jobs,
  jobStages,
  mailThreads,
  offers,
  poolEntries,
  scorecards,
  signatureEnvelopes,
  signatureEvidenceEvents,
  tasks,
} from "@harly/db";
import { OFFER_DOCUMENT_TARGET_TYPES } from "@harly/db/document-targets";

import { getActiveMemberPolicy } from "@/features/jobs/member-access";
import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { evaluationMaterial, retireScores } from "@/features/evaluations/merge-material";
import { rewriteSearchText } from "@/features/search/search-text";
import {
  candidateScopeSql,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { logAuditEvent } from "@/lib/audit-log";
import { isTransactionAbort, withConcurrencyRetry } from "@/lib/concurrent";
import type { PersistedDomainEvent } from "@/server/events/emit";
import { publishRecordEvents } from "@/server/events/record-events";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import {
  conflictingFields,
  resolveMergedProfile,
  type MergeFieldChoices,
  type MergeFieldKey,
  type MergeProfile,
} from "./merge-fields";
import { applicationIdsOf, candidateDocumentIds } from "./lifecycle/context";
import type { MergeContext } from "./lifecycle/contract";
import { mergeDomains } from "./lifecycle/registry";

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
 * Refused while either record has an open privacy request or deletion, a legal
 * hold, a background action still to reach them, a rejection email still to be
 * sent, or two applications in progress for one job.
 *
 * Needs `candidates:edit` and `candidates:delete` and both candidates inside
 * the actor's role scope; a role limited to some jobs cannot merge candidates
 * that also have applications outside them.
 */

export type MergeBlocker =
  | { code: "sameCandidate" }
  | { code: "anonymized" }
  | { code: "openPrivacyRequest" }
  | { code: "legalHold" }
  | { code: "bulkRunning" }
  | { code: "rejectionPending" }
  | { code: "alreadyMerged" }
  | { code: "sameJob"; jobId: string; jobTitle: string }
  | { code: "interviewOverlap" }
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

/** What of the duplicate does not survive the merge. */
export type MergeLosses = {
  /** Portal sessions: they are signed out. */
  sessions: number;
  /** Its portal password, when the kept record has its own. */
  password: number;
  /** Emailed links that stop working, of either record. */
  links: number;
  /** Open interview booking invitations, which are withdrawn. */
  invitations: number;
  /** Tags the kept record already has. */
  tags: number;
  /** Its talent pool entry, when the kept record is already in the pool. */
  poolEntry: number;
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
  losses: MergeLosses;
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
  earliestStartDate: candidates.earliestStartDate,
  noticePeriod: candidates.noticePeriod,
  interviewAvailability: candidates.interviewAvailability,
};

type LoadedCandidate = MergeProfile & {
  id: string;
  anonymizedAt: Date | null;
  earliestStartDate: string | null;
  noticePeriod: string | null;
  interviewAvailability: string | null;
};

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

  const ref = (candidateId: string) => ({ workspaceId: actor.workspaceId, candidateId });
  const applicationIds: string[] = [];
  const documentIds: string[] = [];
  for (const id of ids) {
    const theirs = await applicationIdsOf(executor, ref(id));
    applicationIds.push(...theirs);
    documentIds.push(...(await candidateDocumentIds(executor, ref(id), theirs)));
  }
  if (await underLegalHold(executor, actor.workspaceId, ids, documentIds)) {
    blockers.push({ code: "legalHold" });
  }

  const [running] = await executor
    .select({ id: bulkOperationItems.id })
    .from(bulkOperationItems)
    .innerJoin(bulkOperations, eq(bulkOperations.id, bulkOperationItems.operationId))
    .where(
      and(
        eq(bulkOperationItems.workspaceId, actor.workspaceId),
        inArray(bulkOperationItems.candidateId, ids),
        eq(bulkOperationItems.status, "pending"),
        inArray(bulkOperations.status, ["queued", "running"]),
      ),
    )
    .limit(1);
  if (running) blockers.push({ code: "bulkRunning" });

  // The queued email is addressed to the record as it is now, and nothing about
  // the application may change before the candidate has heard.
  if (
    (await pendingRejectionNotices(actor.workspaceId, applicationIds, new Date(), executor)).size > 0
  ) {
    blockers.push({ code: "rejectionPending" });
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
  // One person cannot be in two interviews: merged, one of them would be double booked.
  const [overlap] = (await executor.execute(sql`
    select 1 as "found" from interviews a join interviews b
      on b.workspace_id = a.workspace_id and b.candidate_id = ${pair.duplicate.id} and b.status = 'scheduled'
      and a.scheduled_at < b.scheduled_at + b.duration_mins * interval '1 minute'
      and b.scheduled_at < a.scheduled_at + a.duration_mins * interval '1 minute'
    where a.workspace_id = ${actor.workspaceId} and a.candidate_id = ${pair.survivor.id} and a.status = 'scheduled'
      and greatest(a.scheduled_at + a.duration_mins * interval '1 minute', b.scheduled_at + b.duration_mins * interval '1 minute') > now()
    limit 1
  `)) as unknown as unknown[];
  if (overlap) blockers.push({ code: "interviewOverlap" });
  return blockers;
}

/** An unreleased hold on a document or on signature evidence of either record. */
async function underLegalHold(
  executor: Executor,
  workspaceId: string,
  candidateIds: string[],
  documentIds: string[],
): Promise<boolean> {
  const offerIds = (
    await executor
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), inArray(offers.candidateId, candidateIds)))
  ).map((row) => row.id);
  const offerDocuments =
    offerIds.length === 0
      ? []
      : await executor
          .select({ id: documentAssociations.documentId })
          .from(documentAssociations)
          .where(
            and(
              eq(documentAssociations.workspaceId, workspaceId),
              inArray(documentAssociations.targetType, [...OFFER_DOCUMENT_TARGET_TYPES]),
              inArray(documentAssociations.targetId, offerIds),
            ),
          );
  const documents = [...documentIds, ...offerDocuments.map((row) => row.id)];
  if (documents.length > 0) {
    const [held] = await executor
      .select({ id: documentLegalHolds.id })
      .from(documentLegalHolds)
      .where(
        and(
          eq(documentLegalHolds.workspaceId, workspaceId),
          inArray(documentLegalHolds.documentId, documents),
          isNull(documentLegalHolds.releasedAt),
        ),
      )
      .limit(1);
    if (held) return true;
  }
  if (offerIds.length === 0) return false;
  const [evidence] = await executor
    .select({ id: signatureEvidenceEvents.id })
    .from(signatureEvidenceEvents)
    .innerJoin(signatureEnvelopes, eq(signatureEnvelopes.id, signatureEvidenceEvents.envelopeId))
    .where(
      and(
        eq(signatureEvidenceEvents.workspaceId, workspaceId),
        inArray(signatureEnvelopes.offerId, offerIds),
        eq(signatureEvidenceEvents.legalHold, true),
      ),
    )
    .limit(1);
  return Boolean(evidence);
}

async function countLosses(
  executor: Executor,
  workspaceId: string,
  survivorId: string,
  duplicateId: string,
): Promise<MergeLosses> {
  const applicationIds = [
    ...(await applicationIdsOf(executor, { workspaceId, candidateId: survivorId })),
    ...(await applicationIdsOf(executor, { workspaceId, candidateId: duplicateId })),
  ];
  const [row] = (await executor.execute(sql`
    select
      (select count(*)::int from ${candidatePortalSessions} where ${candidatePortalSessions.workspaceId} = ${workspaceId} and ${candidatePortalSessions.candidateId} = ${duplicateId}) as "sessions",
      (select count(*)::int from ${candidatePortalCredentials} d where d.candidate_id = ${duplicateId}
        and exists (select 1 from ${candidatePortalCredentials} k where k.candidate_id = ${survivorId})) as "password",
      (select count(*)::int from ${candidateTags} d where d.candidate_id = ${duplicateId}
        and exists (select 1 from ${candidateTags} k where k.candidate_id = ${survivorId} and lower(k.label) = lower(d.label))) as "tags",
      (select count(*)::int from ${poolEntries} d where d.candidate_id = ${duplicateId} and d.removed_at is null
        and exists (select 1 from ${poolEntries} k where k.candidate_id = ${survivorId} and k.removed_at is null)) as "poolEntry"
  `)) as unknown as Array<Pick<MergeLosses, "sessions" | "password" | "tags" | "poolEntry">>;
  const [links] = await executor
    .select({ total: count() })
    .from(candidateLinks)
    .where(
      and(
        eq(candidateLinks.workspaceId, workspaceId),
        isNull(candidateLinks.usedAt),
        isNull(candidateLinks.revokedAt),
        sql`${candidateLinks.expiresAt} > now()`,
        or(
          inArray(candidateLinks.candidateId, [survivorId, duplicateId]),
          applicationIds.length > 0 ? inArray(candidateLinks.applicationId, applicationIds) : undefined,
        ),
      ),
    );
  const [invitations] = await executor
    .select({ total: count() })
    .from(interviewInvitations)
    .innerJoin(applications, eq(applications.id, interviewInvitations.applicationId))
    .where(
      and(
        eq(interviewInvitations.workspaceId, workspaceId),
        eq(applications.candidateId, duplicateId),
        eq(interviewInvitations.status, "open"),
      ),
    );
  return { ...row!, links: Number(links?.total ?? 0), invitations: Number(invitations?.total ?? 0) };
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
  const [survivor, duplicate, moves, losses, blockers] = await Promise.all([
    summarise(db, actor, pair.survivor),
    summarise(db, actor, pair.duplicate),
    countMoves(db, input.workspaceId, pair.duplicate.id),
    countLosses(db, input.workspaceId, pair.survivor.id, pair.duplicate.id),
    findBlockers(db, actor, pair),
  ]);
  const conflicts = conflictingFields(pair.survivor, pair.duplicate).map((key) => ({
    key,
    keep: display(pair.survivor[key]),
    merge: display(pair.duplicate[key]),
  }));
  return { survivor, duplicate, moves, losses, conflicts, blockers };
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
  const result = await withConcurrencyRetry(() => db.transaction(async (tx) => {
    tagEvents.length = 0;
    const lockApplications = () =>
      tx
        .select({ id: applications.id })
        .from(applications)
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            inArray(applications.candidateId, [survivorId, duplicateId]),
          ),
        )
        .orderBy(applications.id)
        .for("update");
    // Applications before their candidates, the order in which a booking or a
    // stage change takes them. The other way round, each waits for the other and
    // PostgreSQL ends one of the two.
    await lockApplications();
    // Two people merging the same records queue here; the second finds it done.
    const locked = await tx
      .select({ id: candidates.id, mergedIntoId: candidates.mergedIntoId })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          inArray(candidates.id, [survivorId, duplicateId]),
          candidateScopeSql(actor, candidates.id),
        ),
      )
      .orderBy(candidates.id)
      .for("update");
    if (locked.some((row) => row.mergedIntoId)) throw new MergeRefused({ code: "alreadyMerged" });
    const pair = await loadPair(tx, actor, survivorId, duplicateId, true);
    // Again, for an application added before the candidates were locked. From here
    // on a new one for either candidate waits for the merge.
    await lockApplications();

    const blockers = await findBlockers(tx, actor, pair);
    if (blockers.length > 0) {
      throw new MergeRefused(blockers[0]!);
    }
    const moved = await countMoves(tx, workspaceId, duplicateId);
    const now = new Date();

    const applicationIds = async (candidateId: string) =>
      applicationIdsOf(tx, { workspaceId, candidateId });
    const context: MergeContext = {
      tx,
      workspaceId,
      survivorId,
      duplicateId,
      duplicateEmail: pair.duplicate.email,
      survivorApplicationIds: await applicationIds(survivorId),
      duplicateApplicationIds: await applicationIds(duplicateId),
      now,
      audit: {},
      actorId: input.actorUserId,
      events: tagEvents,
    };
    // Everything the duplicate owns: each domain moves its own tables.
    // Read before files and profile move, to tell whose scores no longer match.
    const materialBefore = [
      { applicationIds: context.survivorApplicationIds, was: await evaluationMaterial(tx, workspaceId, survivorId) },
      { applicationIds: context.duplicateApplicationIds, was: await evaluationMaterial(tx, workspaceId, duplicateId) },
    ];
    await mergeDomains(context);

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
        searchText: null,
        earliestStartDate: null,
        noticePeriod: null,
        interviewAvailability: null,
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
        // What only one of the two said about their availability is kept.
        earliestStartDate: pair.survivor.earliestStartDate ?? pair.duplicate.earliestStartDate,
        noticePeriod: pair.survivor.noticePeriod ?? pair.duplicate.noticePeriod,
        interviewAvailability: pair.survivor.interviewAvailability ?? pair.duplicate.interviewAvailability,
        updatedAt: now,
      })
      .where(eq(candidates.id, survivorId));
    await rewriteSearchText(tx, workspaceId, [survivorId]);

    const material = await evaluationMaterial(tx, workspaceId, survivorId);
    const retired = await retireScores(
      tx,
      workspaceId,
      materialBefore.filter((side) => side.was !== material).flatMap((side) => side.applicationIds),
    );
    if (retired > 0) context.audit.scoresRetired = retired;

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

    const event = await persistDomainEvent(tx, {
      name: "candidate.merged",
      workspaceId,
      actorId: input.actorUserId,
      aggregateType: "candidate",
      aggregateId: survivorId,
      payload: { candidate: { id: survivorId }, mergedCandidateId: duplicateId },
    });

    return { moved, audit: context.audit, event };
  }), { isConflict: isTransactionAbort });

  await publishPersistedDomainEvents([result.event]);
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
      metadata: { mergedCandidateId: duplicateId, moved: { ...result.moved }, ...result.audit },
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

export class MergeRefused extends ApiError {
  constructor(readonly blocker: MergeBlocker) {
    super("conflict", blockerMessage(blocker));
  }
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
    case "legalHold":
      return "Documents of one of these candidates are under a legal hold. Release it before merging.";
    case "bulkRunning":
      return "A background action is still working on one of these candidates. Wait for it to finish, or stop it.";
    case "rejectionPending":
      return "A rejection email for one of these candidates has not been sent yet. Merge after it is sent.";
    case "alreadyMerged":
      return "These records were already merged.";
    case "sameJob":
      return `Both candidates have an application in progress for ${blocker.jobTitle}. Reject or withdraw one of them first.`;
    case "interviewOverlap":
      return "Both candidates have an interview scheduled at the same time. Move or cancel one of them first.";
    case "outOfScope":
      return "One of these candidates has applications on jobs you cannot access, so you cannot merge them.";
  }
}

export { resolveMergedCandidateId } from "./merged-pointer";
