import "server-only";

import { deleteSelfIdentification } from "@/features/compliance/self-id-store";

import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";

import {
  aiEvaluations,
  activityEvents,
  candidateEmbeddings,
  candidateFiles,
  candidates,
  db,
  evaluationJobs,
} from "@harly/db";
import { OFFER_DOCUMENT_TARGET_TYPES } from "@harly/db/document-targets";

import { storage } from "@/lib/storage";
import { createLogger } from "@/lib/logger";
import { workspaceStorageKeyFromUrl } from "./lifecycle/storage-key";
import {
  candidateCopyStorageKeys,
  candidateOwnedIds,
  clearCandidateCopies,
  findCandidatePayloads,
} from "./retention-copies";
import {
  applyDocumentRetention,
  candidateDocuments,
  retentionSummary,
  targetTypes,
} from "./retention-documents";
import { CandidateBusyError, type PayloadMatches } from "./retention-team-text";

const log = createLogger("candidate-retention");

/**
 * What an anonymization covers, stored on its `candidate.anonymized` activity
 * entry. Raise it when anonymization clears more than before: candidates
 * anonymized under an older version are cleaned again, once, by the next runs.
 * Entries without a version predate this and only covered the profile.
 */
const REDACTION_VERSION = 5;

/** How long after anonymizing the second pass runs. */
const SETTLE_MINUTES = 10;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function payloadsOf(candidateId: string, workspaceId: string): Promise<PayloadMatches> {
  return (await findCandidatePayloads([{ candidateId, workspaceId }])).get(candidateId)!;
}

export type RetentionOutcome =
  | "anonymized"
  | "skipped_blocking_status"
  | "skipped_legal_hold"
  | "skipped_talent_consent"
  | "skipped_merged"
  | "failed";

type DueCandidate = { id: string; workspaceId: string; thresholdMonths: number };

/**
 * A talent consent that is neither withdrawn, superseded nor expired moves the
 * automatic retention date. It blocks nothing a person asks for.
 */
function hasLiveTalentConsent(candidateId: SQL): SQL {
  return sql`exists (
    select 1 from "talent_consents" tc
    where tc."candidate_id" = ${candidateId} and tc."withdrawn_at" is null
      and tc."superseded_at" is null and tc."expires_at" > now()
  )`;
}

/**
 * Candidates whose last activity is older than their workspace's retention
 * window (applicants or talent-pool, whichever applies), for workspaces that
 * opted into automatic enforcement. Candidates still in an active pipeline or
 * already hired never qualify — enforced here AND re-checked per-candidate in
 * `anonymizeCandidateForRetention` to close any TOCTOU gap.
 */
export async function findDueCandidatesForRetention(
  limit: number,
): Promise<DueCandidate[]> {
  const rows = (await db.execute(sql`
    with held_candidates as materialized (${heldCandidateIds()})
    select c."id" as "id", c."workspace_id" as "workspace_id",
      case
        when exists (
          select 1 from "pool_entries" pe
          where pe."candidate_id" = c."id" and pe."removed_at" is null
        ) then ws."data_retention_talent_pool_months"
        else ws."data_retention_applicants_months"
      end as "threshold_months"
    from "candidates" c
    inner join "workspace_settings" ws on ws."organization_id" = c."workspace_id"
    where ws."data_retention_enabled" = true
      and c."deleted_at" is null
      and c."anonymized_at" is null
      and not ${hasLiveTalentConsent(sql`c."id"`)}
      -- Never anonymized, so left in they would fill every run's batch for good.
      and not exists (select 1 from held_candidates h where h.id = c."id")
      and not exists (
        select 1 from "applications" a2
        where a2."candidate_id" = c."id" and a2."status" in ('active', 'hired')
      )
      and greatest(
        c."updated_at",
        coalesce((select max(a."updated_at") from "applications" a where a."candidate_id" = c."id"), c."updated_at")
      ) <= now() - (
        (case
          when exists (
            select 1 from "pool_entries" pe
            where pe."candidate_id" = c."id" and pe."removed_at" is null
          ) then ws."data_retention_talent_pool_months"
          else ws."data_retention_applicants_months"
        end)::text || ' months'
      )::interval
    order by c."updated_at" asc
    limit ${limit}
  `)) as unknown as Array<{ id: string; workspace_id: string; threshold_months: number }>;

  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    thresholdMonths: row.threshold_months,
  }));
}

/**
 * Everybody with a document that was ever held: one of theirs, or of an
 * application or offer of theirs. A set to compare against, computed once: a
 * check per candidate reads every hold for each of them.
 */
function heldCandidateIds(): SQL {
  return sql`
    with held as materialized (
      select da."target_type" as type, da."target_id" as id from "document_legal_holds" h
      inner join "document_associations" da
        on da."document_id" = h."document_id" and da."workspace_id" = h."workspace_id"
      where da."target_id" is not null
    )
    select id from held where type = 'candidate'
    union all
    select a."candidate_id" from held inner join "applications" a on a."id" = held.id
      where held.type = 'application'
    union all
    select o."candidate_id" from held inner join "offers" o on o."id" = held.id
      where held.type in (${targetTypes(OFFER_DOCUMENT_TARGET_TYPES)})`;
}

const underLegalHold = (candidateId: SQL) => sql`${candidateId} in (${heldCandidateIds()})`;

const openOrHired = (candidateId: SQL) => sql`exists (
  select 1 from "applications" a where a."candidate_id" = ${candidateId} and a."status" in ('active', 'hired')
)`;

/**
 * Lock the candidate for the rest of the transaction. Whatever would add a row
 * for them now waits, so the checks that follow stay true until the commit.
 */
async function lockCandidate(tx: Tx, candidateId: string, workspaceId: string) {
  const [candidate] = await tx
    .select({
      anonymizedAt: candidates.anonymizedAt,
      mergedIntoId: candidates.mergedIntoId,
      avatarUrl: candidates.avatarUrl,
    })
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)))
    .for("update");
  return candidate;
}

/** Why retention may not touch this candidate, read under their lock. */
async function blockedBy(tx: Tx, candidateId: string) {
  const [row] = (await tx.execute(sql`
    select ${openOrHired(sql`${candidateId}::uuid`)} as "busy", ${underLegalHold(sql`${candidateId}::uuid`)} as "held"
  `)) as unknown as Array<{ busy: boolean; held: boolean }>;
  if (row!.busy) return "skipped_blocking_status" as const;
  if (row!.held) return "skipped_legal_hold" as const;
  return null;
}

/**
 * Erase the stored files nothing kept points at. Under the candidate's lock, so
 * no file of an application that just arrived is lost.
 */
async function eraseFiles(keys: Iterable<string>, kept: ReadonlySet<string>) {
  const results = await Promise.allSettled(
    [...new Set(keys)].filter((key) => !kept.has(key)).map((key) => storage.delete(key)),
  );
  if (results.some((result) => result.status === "rejected")) {
    throw new Error("Could not erase every stored object.");
  }
}

/**
 * Anonymize one candidate for data-retention compliance: redact PII, delete
 * their documents except signed ones and those of accepted offers
 * (`retention-documents.ts`), clear the copies and what was written about them
 * (`retention-copies.ts`), and keep the candidate and pipeline rows for
 * historical metrics. One transaction, safe to retry.
 */
export async function anonymizeCandidateForRetention(
  candidateId: string,
  workspaceId: string,
  thresholdMonths: number,
  /** From `findCandidatePayloads` for the whole batch; found here when absent. */
  found?: PayloadMatches,
): Promise<RetentionOutcome> {
  try {
    const payloads = found ?? (await payloadsOf(candidateId, workspaceId));
    return await db.transaction(async (tx) => {
      const candidate = await lockCandidate(tx, candidateId, workspaceId);
      // A merged record is an empty stub: its data belongs to the survivor now.
      if (candidate?.mergedIntoId) return "skipped_merged" as const;
      if (!candidate || candidate.anonymizedAt) {
        throw new Error("Candidate was already anonymized or removed.");
      }
      const blocked = await blockedBy(tx, candidateId);
      if (blocked) return blocked;
      const [consent] = (await tx.execute(
        sql`select ${hasLiveTalentConsent(sql`${candidateId}::uuid`)} as "live"`,
      )) as unknown as Array<{ live: boolean }>;
      if (consent!.live) return "skipped_talent_consent" as const;

      const ref = { candidateId, workspaceId };
      const owned = await candidateOwnedIds(tx, ref);
      const theirs = await candidateDocuments(tx, ref, owned);
      const files = await tx
        .select({ fileUrl: candidateFiles.fileUrl })
        .from(candidateFiles)
        .where(eq(candidateFiles.candidateId, candidateId));
      const urlKeys = [...files.map((file) => file.fileUrl), candidate.avatarUrl]
        .flatMap((url) => (url ? [workspaceStorageKeyFromUrl(workspaceId, url)] : []))
        .filter((key): key is string => Boolean(key));
      const copyKeys = await candidateCopyStorageKeys(ref, tx);

      // Before the redaction below: these still need the candidate's own details.
      await clearCandidateCopies(tx, {
        ...ref,
        documentIds: [...theirs.erase, ...theirs.keep.map((row) => row.id)],
        payloads,
      });
      await applyDocumentRetention(tx, ref, theirs, owned.offerIds);

      // Derived artifacts can retain candidate data even after the raw resume
      // is removed. They are not needed for anonymized historical metrics.
      await tx.delete(aiEvaluations).where(eq(aiEvaluations.candidateId, candidateId));
      await tx.delete(candidateEmbeddings).where(eq(candidateEmbeddings.candidateId, candidateId));
      await tx.delete(evaluationJobs).where(eq(evaluationJobs.candidateId, candidateId));
      await tx.delete(candidateFiles).where(eq(candidateFiles.candidateId, candidateId));
      // Self-identification is special-category data: once the retention
      // period ends it goes, even though anonymized pipeline metrics stay.
      await deleteSelfIdentification({ workspaceId, candidateId }, tx);

      const now = new Date();
      await tx
        .update(candidates)
        .set({
          firstName: "Redacted",
          lastName: "Candidate",
          email: `redacted+${candidateId}@anonymized.invalid`,
          phone: null,
          address: null,
          location: null,
          linkedinUrl: null,
          githubUrl: null,
          websiteUrl: null,
          avatarUrl: null,
          headline: null,
          summary: null,
          skills: [],
          educationEntries: [],
          experienceEntries: [],
          searchText: null,
          earliestStartDate: null,
          noticePeriod: null,
          interviewAvailability: null,
          anonymizedAt: now,
          updatedAt: now,
        })
        .where(eq(candidates.id, candidateId));

      await tx.insert(activityEvents).values({
        workspaceId,
        actorId: null,
        entityType: "candidate",
        entityId: candidateId,
        type: "candidate.anonymized",
        metadata: {
          reason: "data_retention",
          thresholdMonths,
          ...retentionSummary(theirs),
          redactionVersion: REDACTION_VERSION,
        },
      });

      // Last: a failure here rolls the rows back and the next run retries.
      await eraseFiles([...theirs.eraseKeys, ...urlKeys, ...copyKeys], theirs.keepKeys);
      return "anonymized" as const;
    });
  } catch (error) {
    if (error instanceof CandidateBusyError) return "skipped_blocking_status";
    log.error({ error, candidateId }, "retention: anonymization failed, will retry next run");
    return "failed";
  }
}

/**
 * Candidates anonymized before anonymization covered everything it covers now,
 * and new ones due their second pass. The version and `settled` on the activity
 * entry are the markers, so a finished candidate is never selected again.
 */
export async function findAnonymizedCandidatesToClean(
  limit: number,
): Promise<Array<{ id: string; workspaceId: string }>> {
  const marked = (extra: SQL) => sql`exists (
    select 1 from "activity_events" ae
    where ae."entity_type" = 'candidate' and ae."entity_id" = ${candidates.id}
      and ae."type" = 'candidate.anonymized'
      and (ae."metadata"->>'redactionVersion')::int >= ${REDACTION_VERSION} and ${extra}
  )`;
  return db
    .select({ id: candidates.id, workspaceId: candidates.workspaceId })
    .from(candidates)
    .where(
      and(
        isNotNull(candidates.anonymizedAt),
        sql`not ${marked(sql`ae."metadata"->>'settled' = 'true'`)}`,
        // Work that was already under way can write once more; give it time.
        sql`(not ${marked(sql`true`)} or ${candidates.anonymizedAt} <= now() - make_interval(mins => ${SETTLE_MINUTES}))`,
        sql`not ${openOrHired(sql`${candidates.id}`)}`,
        sql`not ${underLegalHold(sql`${candidates.id}`)}`,
      ),
    )
    .orderBy(candidates.anonymizedAt, candidates.id)
    .limit(limit);
}

/**
 * Finish the anonymization of a candidate that was anonymized under an older
 * `REDACTION_VERSION`, or go over a recent one a second time. Idempotent; a
 * failure leaves the marker unset, so the next run retries.
 */
export async function cleanAnonymizedCandidate(
  candidateId: string,
  workspaceId: string,
  found?: PayloadMatches,
): Promise<"cleaned" | "busy" | "failed"> {
  try {
    const payloads = found ?? (await payloadsOf(candidateId, workspaceId));
    await db.transaction(async (tx) => {
      const candidate = await lockCandidate(tx, candidateId, workspaceId);
      if (!candidate?.anonymizedAt || (await blockedBy(tx, candidateId))) {
        throw new Error("The candidate can no longer be cleaned.");
      }
      const ref = { candidateId, workspaceId };
      const owned = await candidateOwnedIds(tx, ref);
      // Only what was there when they were anonymized; later uploads are not old data.
      const theirs = await candidateDocuments(tx, ref, owned, candidate.anonymizedAt);
      const copyKeys = await candidateCopyStorageKeys(ref, tx);
      await clearCandidateCopies(tx, {
        ...ref,
        documentIds: [...theirs.erase, ...theirs.keep.map((row) => row.id)],
        payloads,
      });
      await applyDocumentRetention(tx, ref, theirs, owned.offerIds);

      const summary = theirs.erase.length + theirs.keep.length > 0 ? retentionSummary(theirs) : {};
      const marker = { redactionVersion: REDACTION_VERSION, settled: true };
      const marked = await tx
        .update(activityEvents)
        .set({
          metadata: sql`coalesce(${activityEvents.metadata}, '{}'::jsonb) || ${JSON.stringify(marker)}::jsonb
            || case when ${activityEvents.metadata} ? 'documentsRetained' then '{}'::jsonb else ${JSON.stringify(summary)}::jsonb end`,
          updatedAt: sql`${activityEvents.updatedAt}`,
        })
        .where(
          and(
            eq(activityEvents.workspaceId, workspaceId),
            eq(activityEvents.entityType, "candidate"),
            eq(activityEvents.entityId, candidateId),
            eq(activityEvents.type, "candidate.anonymized"),
          ),
        )
        .returning({ id: activityEvents.id });
      if (marked.length === 0) {
        await tx.insert(activityEvents).values({
          workspaceId,
          actorId: null,
          entityType: "candidate",
          entityId: candidateId,
          type: "candidate.anonymized",
          metadata: { reason: "data_retention", ...summary, ...marker },
        });
      }
      await eraseFiles([...theirs.eraseKeys, ...copyKeys], theirs.keepKeys);
    });
    return "cleaned";
  } catch (error) {
    if (error instanceof CandidateBusyError) return "busy";
    log.error({ error, candidateId }, "retention: could not finish an earlier anonymization, will retry next run");
    return "failed";
  }
}
