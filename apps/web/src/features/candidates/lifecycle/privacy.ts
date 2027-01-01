import { tableSection } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import {
  activityEvents,
  candidateDemographics,
  candidateNotes,
  consentRecords,
  db,
  documentAssociations,
  dsarRequests,
  emailSuppressions,
  offers,
  signatureEnvelopes,
  signatureEvents,
  signatureEvidenceEvents,
  signatureRecipients,
  tasks,
} from "@harly/db";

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
  type AccessContext,
} from "./contract";

const theirTasks = ({ workspaceId, candidateId, applicationIds }: AccessContext) =>
  db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), or(eq(tasks.candidateId, candidateId), inArray(tasks.applicationId, applicationIds))));

const theirNotes = ({ workspaceId, candidateId }: AccessContext) =>
  db
    .select({ id: candidateNotes.id })
    .from(candidateNotes)
    .where(and(eq(candidateNotes.workspaceId, workspaceId), eq(candidateNotes.candidateId, candidateId)));

/** Signature requests in which the candidate was a signer. */
function signatureSections(context: AccessContext) {
  const { workspaceId, candidateId, mergedIds, addresses } = context;
  const signer = and(
    eq(signatureRecipients.workspaceId, workspaceId),
    or(
      inArray(signatureRecipients.clientUserId, [candidateId, ...mergedIds]),
      inArray(sql`lower(${signatureRecipients.email})`, addresses),
    ),
  );
  const theirs = db.select({ id: signatureRecipients.envelopeId }).from(signatureRecipients).where(signer);
  const theirRecipients = db.select({ id: signatureRecipients.id }).from(signatureRecipients).where(signer);
  // Requests they were asked to sign, and those for their offers and documents.
  const theirEnvelopes = db
    .select({ id: signatureEnvelopes.id })
    .from(signatureEnvelopes)
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, workspaceId),
        or(
          inArray(signatureEnvelopes.id, theirs),
          inArray(
            signatureEnvelopes.offerId,
            db.select({ id: offers.id }).from(offers).where(and(eq(offers.workspaceId, workspaceId), eq(offers.candidateId, candidateId))),
          ),
          inArray(
            signatureEnvelopes.documentId,
            db
              .select({ id: documentAssociations.documentId })
              .from(documentAssociations)
              .where(and(eq(documentAssociations.workspaceId, workspaceId), eq(documentAssociations.targetId, candidateId))),
          ),
        ),
      ),
    );
  return [
    tableSection(context, "signatureRequests", {
      table: signatureEnvelopes,
      where: and(eq(signatureEnvelopes.workspaceId, workspaceId), inArray(signatureEnvelopes.id, theirEnvelopes)),
    }),
    tableSection(context, "signatureRecipient", {
      table: signatureRecipients,
      where: signer,
    }),
    tableSection(context, "signatureEvents", {
      table: signatureEvents,
      where: and(eq(signatureEvents.workspaceId, workspaceId), inArray(signatureEvents.envelopeId, theirEnvelopes)),
    }),
    tableSection(context, "signatureEvidence", {
      table: signatureEvidenceEvents,
      where: and(
        eq(signatureEvidenceEvents.workspaceId, workspaceId),
        inArray(signatureEvidenceEvents.recipientId, theirRecipients),
      ),
    }),
  ];
}

const EVIDENCE: TableTreatments = {
  merge: excluded("signature evidence is never rewritten"),
  anonymize: keptAsEvidence("signature evidence"),
  erase: keptAsEvidence("signature evidence"),
  export: excluded("signature evidence"),
  accessExport: handled,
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
      accessExport: handled,
    },
    dsar_requests: {
      merge: handled,
      anonymize: keptAsEvidence("record of how a data request was handled"),
      erase: handled,
      export: excluded("the requests themselves"),
      accessExport: handled,
    },
    candidate_deletion_jobs: excludedFromAll(
      "record of an erasure; an unfinished one blocks a merge and the key is set to null",
    ),
    activity_events: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("internal timeline"),
      accessExport: handled,
    },
    candidate_demographics: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("voluntary self-identification, only reported in aggregate"),
      accessExport: excluded("voluntary self-identification: the team never sees one person's answers"),
    },
    candidate_duplicate_dismissals: {
      merge: excluded("a merged record is never suggested again"),
      anonymize: excluded("ids only"),
      erase: cascade("candidate_duplicate_dismissals_candidate_a_id_candidates_id_fk"),
      export: excluded("duplicate review decisions"),
      accessExport: excluded("derived: ids of a duplicate review decision"),
    },
    audit_logs: {
      merge: excluded("never rewritten"),
      anonymize: keptAsEvidence("who did what"),
      erase: keptAsEvidence("who did what"),
      export: excluded("internal security log"),
      accessExport: excluded("security log of members' actions, with their sign-in details; the candidate's history is in the activity"),
    },
    email_suppressions: {
      merge: excluded("keyed by address"),
      anonymize: keptAsEvidence("keeps a do-not-mail decision enforceable"),
      erase: keptAsEvidence("keeps a do-not-mail decision enforceable"),
      export: excluded("delivery list keyed by address"),
      accessExport: handled,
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
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds, mergedIds, addresses } = context;
    return [
      tableSection(context, "consents", {
        table: consentRecords,
        where: and(eq(consentRecords.workspaceId, workspaceId), eq(consentRecords.candidateId, candidateId)),
      }),
      tableSection(context, "privacyRequests", {
        table: dsarRequests,
        where: and(eq(dsarRequests.workspaceId, workspaceId), eq(dsarRequests.candidateId, candidateId)),
      }),
      tableSection(context, "activity", {
        table: activityEvents,
        where: and(
          eq(activityEvents.workspaceId, workspaceId),
          or(
            and(eq(activityEvents.entityType, "candidate"), inArray(activityEvents.entityId, [candidateId, ...mergedIds])),
            and(eq(activityEvents.entityType, "application"), inArray(activityEvents.entityId, applicationIds)),
            // Of their tasks, notes and documents.
            and(eq(activityEvents.entityType, "task"), inArray(activityEvents.entityId, theirTasks(context))),
            and(eq(activityEvents.entityType, "note"), inArray(activityEvents.entityId, theirNotes(context))),
            and(
              eq(activityEvents.entityType, "document"),
              inArray(
                activityEvents.entityId,
                db
                  .select({ id: documentAssociations.documentId })
                  .from(documentAssociations)
                  .where(
                    and(
                      eq(documentAssociations.workspaceId, workspaceId),
                      or(
                        and(eq(documentAssociations.targetType, "candidate"), eq(documentAssociations.targetId, candidateId)),
                        and(eq(documentAssociations.targetType, "application"), inArray(documentAssociations.targetId, applicationIds)),
                      ),
                    ),
                  ),
              ),
            ),
          ),
        ),
        flags: {
          columns: { entityId: activityEvents.entityId },
          of: (row) => (context.heldApplicationIds.has(String(row.entityId)) ? ["held_rejection"] : []),
        },
      }),
      tableSection(context, "emailSuppressions", {
        table: emailSuppressions,
        where: and(eq(emailSuppressions.workspaceId, workspaceId), inArray(sql`lower(${emailSuppressions.email})`, addresses)),
      }),
      ...signatureSections(context),
    ];
  },
};
