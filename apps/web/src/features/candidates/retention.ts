import "server-only";

import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";

import { activityEvents, applications, candidates, db } from "@harly/db";

import { storage } from "@/lib/storage";
import { createLogger } from "@/lib/logger";
import type { PayloadMatches } from "./lifecycle/contract";
import {
  candidateCopyStorageKeys,
  clearCandidateCopies,
  findCandidatePayloads,
} from "./retention-copies";

const log = createLogger("candidate-retention");

/**
 * What an anonymization covers, stored on its `candidate.anonymized` activity
 * entry. Raise it when anonymization clears more than before: candidates
 * anonymized under an older version are cleaned again, once, by the next runs.
 * Entries without a version predate this and only covered the profile.
 */
const REDACTION_VERSION = 3;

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
 * Anonymize one candidate for data-retention compliance: redact PII, delete
 * their documents' stored bytes, clear every copy (`lifecycle/`) and keep the
 * candidate + pipeline rows for historical metrics. Idempotent (guarded by
 * `anonymizedAt is null`) and safe to retry — storage deletion happens before
 * any DB write, and the whole write set is one transaction. The candidate row
 * is locked for all of it, so a merge or a new application waits.
 */
export async function anonymizeCandidateForRetention(
  candidateId: string,
  workspaceId: string,
  thresholdMonths: number,
  /** From `findCandidatePayloads` for the whole batch; found here when absent. */
  found?: PayloadMatches,
): Promise<RetentionOutcome> {
  const ref = { candidateId, workspaceId };
  try {
    const payloads = found ?? (await payloadsOf(candidateId, workspaceId));
    return await db.transaction(async (tx): Promise<RetentionOutcome> => {
      const [candidate] = await tx
        .select({ anonymizedAt: candidates.anonymizedAt, mergedIntoId: candidates.mergedIntoId })
        .from(candidates)
        .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)))
        .for("update");
      const [blocking] = await tx
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.candidateId, candidateId), inArray(applications.status, ["active", "hired"])))
        .limit(1);
      if (blocking) return "skipped_blocking_status";

      // documentLegalHolds restricts deletion of its document even after release
      // (see the schema comment) — any hold history at all blocks this candidate.
      const [eligibility] = (await tx.execute(sql`
        select ${underLegalHold(sql`${candidateId}::uuid`)} as "held",
          ${hasLiveTalentConsent(sql`${candidateId}::uuid`)} as "consented"
      `)) as unknown as Array<{ held: boolean; consented: boolean }>;
      if (eligibility!.held) return "skipped_legal_hold";
      // A merged record is an empty stub: its data belongs to the survivor now.
      if (!candidate || candidate.mergedIntoId) return "skipped_merged";
      if (candidate.anonymizedAt) return "failed";
      if (eligibility!.consented) return "skipped_talent_consent";

      const storageKeys = await candidateCopyStorageKeys(ref, { firstTime: true, executor: tx });
      const storageResults = await Promise.allSettled(storageKeys.map((key) => storage.delete(key)));
      if (storageResults.some((result) => result.status === "rejected")) {
        log.error({ candidateId }, "retention: could not erase every stored object, will retry next run");
        return "failed";
      }

      // Before the redaction below: it still needs the candidate's own address.
      const { documentIds } = await clearCandidateCopies(tx, { ...ref, payloads, firstTime: true });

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
        metadata: { reason: "data_retention", thresholdMonths, documentsDeleted: documentIds.length, redactionVersion: REDACTION_VERSION },
      });
      return "anonymized";
    });
  } catch (error) {
    log.error({ error, candidateId }, "retention: anonymization transaction failed");
    return "failed";
  }
}

/** A document of this candidate, or of an application of theirs, was ever held. */
function underLegalHold(candidateId: SQL): SQL {
  return sql`exists (
    select 1 from "document_legal_holds" h
    inner join "document_associations" da
      on da."document_id" = h."document_id" and da."workspace_id" = h."workspace_id"
    where (da."target_type" = 'candidate' and da."target_id" = ${candidateId})
      or (da."target_type" = 'application' and da."target_id" in (
        select a."id" from "applications" a where a."candidate_id" = ${candidateId}
      ))
  )`;
}

/**
 * Candidates anonymized before anonymization covered everything it covers now.
 * The version on the activity entry is the marker, so a cleaned candidate is
 * never selected again.
 */
export async function findAnonymizedCandidatesToClean(
  limit: number,
): Promise<Array<{ id: string; workspaceId: string }>> {
  return db
    .select({ id: candidates.id, workspaceId: candidates.workspaceId })
    .from(candidates)
    .where(
      and(
        isNotNull(candidates.anonymizedAt),
        sql`not exists (
          select 1 from "activity_events" ae
          where ae."entity_type" = 'candidate' and ae."entity_id" = ${candidates.id}
            and ae."type" = 'candidate.anonymized'
            and (ae."metadata"->>'redactionVersion')::int >= ${REDACTION_VERSION}
        )`,
        sql`not exists (
          select 1 from "applications" a
          where a."candidate_id" = ${candidates.id} and a."status" in ('active', 'hired')
        )`,
        sql`not ${underLegalHold(sql`${candidates.id}`)}`,
      ),
    )
    .orderBy(candidates.anonymizedAt, candidates.id)
    .limit(limit);
}

/**
 * Finish the anonymization of a candidate that was anonymized under an older
 * `REDACTION_VERSION`. Idempotent; a failure leaves the marker unset, so the
 * next run retries.
 */
export async function cleanAnonymizedCandidate(
  candidateId: string,
  workspaceId: string,
  found?: PayloadMatches,
): Promise<"cleaned" | "failed"> {
  const eligible = and(
    eq(candidates.id, candidateId),
    eq(candidates.workspaceId, workspaceId),
    isNotNull(candidates.anonymizedAt),
    sql`not ${underLegalHold(sql`${candidates.id}`)}`,
    sql`not exists (
      select 1 from "applications" a
      where a."candidate_id" = ${candidates.id} and a."status" in ('active', 'hired')
    )`,
  );
  try {
    // Before erasing any file, not only before the rows.
    const [allowed] = await db.select({ id: candidates.id }).from(candidates).where(eligible);
    if (!allowed) throw new Error("The candidate can no longer be cleaned.");
    const storageKeys = await candidateCopyStorageKeys({ candidateId, workspaceId });
    await Promise.all(storageKeys.map((key) => storage.delete(key)));
    const payloads = found ?? (await payloadsOf(candidateId, workspaceId));
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(eligible)
        .for("update");
      if (!locked) throw new Error("The candidate can no longer be cleaned.");
      await clearCandidateCopies(tx, { candidateId, workspaceId, payloads });

      const marked = await tx
        .update(activityEvents)
        .set({
          metadata: sql`coalesce(${activityEvents.metadata}, '{}'::jsonb) || jsonb_build_object('redactionVersion', ${REDACTION_VERSION}::int)`,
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
          metadata: { reason: "data_retention", redactionVersion: REDACTION_VERSION },
        });
      }
    });
    return "cleaned";
  } catch (error) {
    log.error({ error, candidateId }, "retention: could not finish an earlier anonymization, will retry next run");
    return "failed";
  }
}
