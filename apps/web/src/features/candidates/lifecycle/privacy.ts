import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import { activityEvents, candidateDemographics, consentRecords, db, dsarRequests } from "@harly/db";

import { deleteSelfIdentification } from "@/features/compliance/self-id-store";

import {
  byRetention,
  cascade,
  excluded,
  excludedFromAll,
  handled,
  keptAsEvidence,
  type CandidateLifecycle,
  type TableTreatments,
} from "./contract";

const EVIDENCE: TableTreatments = {
  merge: excluded("signature evidence is never rewritten"),
  anonymize: keptAsEvidence("signature evidence"),
  erase: keptAsEvidence("signature evidence"),
  export: excluded("signature evidence"),
};

/** Consent, privacy requests, the timeline and what is kept as evidence. */
export const privacyLifecycle: CandidateLifecycle = {
  domain: "privacy",
  tables: {
    consent_records: {
      merge: handled,
      anonymize: keptAsEvidence("proof of the consent given"),
      erase: cascade("consent_records_candidate_id_candidates_id_fk"),
      export: handled,
    },
    dsar_requests: {
      merge: handled,
      anonymize: keptAsEvidence("record of how a data request was handled"),
      erase: handled,
      export: excluded("the requests themselves"),
    },
    candidate_deletion_jobs: excludedFromAll(
      "record of an erasure; an unfinished one blocks a merge and the key is set to null",
    ),
    activity_events: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("internal timeline"),
    },
    candidate_demographics: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("voluntary self-identification, only reported in aggregate"),
    },
    candidate_duplicate_dismissals: {
      merge: excluded("a merged record is never suggested again"),
      anonymize: excluded("ids only"),
      erase: cascade("candidate_duplicate_dismissals_candidate_a_id_candidates_id_fk"),
      export: excluded("duplicate review decisions"),
    },
    audit_logs: {
      merge: excluded("never rewritten"),
      anonymize: keptAsEvidence("who did what"),
      erase: keptAsEvidence("who did what"),
      export: excluded("internal security log"),
    },
    email_suppressions: {
      merge: excluded("keyed by address"),
      anonymize: keptAsEvidence("keeps a do-not-mail decision enforceable"),
      erase: keptAsEvidence("keeps a do-not-mail decision enforceable"),
      export: excluded("delivery list keyed by address"),
    },
    sample_data_items: excludedFromAll("ids of demo records"),
    signature_envelopes: EVIDENCE,
    signature_events: EVIDENCE,
    signature_evidence_events: EVIDENCE,
  },
  async merge({ tx, workspaceId, survivorId, duplicateId, audit }) {
    // Consent and privacy history is evidence: it moves, never disappears. The
    // audit entry says which grants were given under the duplicate record.
    const consents = await tx
      .update(consentRecords)
      .set({ candidateId: survivorId })
      .where(and(eq(consentRecords.workspaceId, workspaceId), eq(consentRecords.candidateId, duplicateId)))
      .returning({ id: consentRecords.id });
    if (consents.length > 0) audit.consentRecordsFromDuplicate = consents.map((row) => row.id);
    await tx.update(dsarRequests).set({ candidateId: survivorId }).where(and(eq(dsarRequests.workspaceId, workspaceId), eq(dsarRequests.candidateId, duplicateId)));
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
    // Self-reported demographics follow the profile that survives; the
    // duplicate's copy is dropped when the survivor has its own.
    await tx.execute(sql`
      delete from candidate_demographics dup using candidate_demographics kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
    `);
    await tx.update(candidateDemographics).set({ candidateId: survivorId }).where(and(eq(candidateDemographics.workspaceId, workspaceId), eq(candidateDemographics.candidateId, duplicateId)));
  },
  async erase({ tx, workspaceId, candidateId, applicationIds, documentIds, processedBy, now }) {
    // Voluntary self-identification answers go explicitly (the FK would also
    // cascade), so erasure never depends on a constraint staying in place.
    await deleteSelfIdentification({ workspaceId, candidateId }, tx);
    await tx
      .delete(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, workspaceId),
          or(
            and(eq(activityEvents.entityType, "candidate"), eq(activityEvents.entityId, candidateId)),
            applicationIds.length > 0
              ? and(
                  eq(activityEvents.entityType, "application"),
                  inArray(activityEvents.entityId, applicationIds),
                )
              : undefined,
            documentIds.length > 0
              ? and(eq(activityEvents.entityType, "document"), inArray(activityEvents.entityId, documentIds))
              : undefined,
          ),
        ),
      );
    await tx
      .update(dsarRequests)
      .set({
        status: "completed",
        processedBy,
        notes: sql`concat_ws(E'\\n\\n', ${dsarRequests.notes}, 'Erasure fulfilled by permanent candidate deletion.')`,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(dsarRequests.workspaceId, workspaceId),
          eq(dsarRequests.candidateId, candidateId),
          eq(dsarRequests.type, "erasure"),
          inArray(dsarRequests.status, ["pending", "processing", "blocked"]),
        ),
      );
  },
  async export({ workspaceId, candidateId }) {
    return {
      consents: await db
        .select({
          type: consentRecords.consentType,
          text: consentRecords.consentText,
          granted: consentRecords.granted,
          withdrawnAt: consentRecords.withdrawnAt,
          createdAt: consentRecords.createdAt,
        })
        .from(consentRecords)
        .where(and(eq(consentRecords.workspaceId, workspaceId), eq(consentRecords.candidateId, candidateId)))
        .orderBy(asc(consentRecords.createdAt)),
    };
  },
};
