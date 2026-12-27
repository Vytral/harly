import "server-only";

import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import {
  activityEvents,
  applicationAnswers,
  applications,
  candidateMessages,
  candidatePortalChallenges,
  candidatePortalCodes,
  candidatePortalCredentials,
  candidatePortalMagicLinks,
  candidatePortalNotifications,
  candidatePortalPasskeys,
  candidatePortalSessions,
  db,
  documentAssociations,
  documents,
  domainEventOutbox,
  emailOutbox,
  mailAttachments,
  mailMessages,
  mailThreads,
  notifications,
  signatureEnvelopes,
  slackDeliveries,
  webhookDeliveries,
} from "@harly/db";

import { workspaceStorageKeyFromUrl } from "./data";
import {
  clearAssessmentText,
  clearExtendedCandidateData,
  extendedStorageKeys,
  findPayloadMatches,
  teamRecordIds,
  type PayloadMatches,
} from "./retention-team-text";

/**
 * Personal data of a candidate that lives outside the `candidates` row: what
 * they wrote when applying, the profile snapshot on each application, their
 * messages, what the team wrote about them (`retention-team-text.ts`, in two groups) and the
 * operational copies (queued emails, notifications, webhook and event
 * payloads, portal access). Retention clears all of it and keeps the
 * application, its outcome, its dates and its stage history for metrics.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
type CandidateRef = { candidateId: string; workspaceId: string };

/**
 * Activity metadata that survives anonymization: ids, codes, dates, scores and
 * the names of teammates and jobs. An allowlist, so a new event type that
 * stores a name, a note or a file name is cleared by default.
 */
const RETAINED_ACTIVITY_METADATA_KEYS = [
  "acceptedAgreements",
  "applicationId",
  "auto",
  "bulk",
  "changed",
  "count",
  "decision",
  "delivery",
  "documentId",
  "documentsDeleted",
  "dueAt",
  "emailSent",
  "featured",
  "from",
  "fromOwnerId",
  "fromStageId",
  "hiredApplicationId",
  "hiredJobId",
  "interviewId",
  "jobId",
  "jobTitle",
  "mentionedName",
  "mentionedUserId",
  "mode",
  "noteId",
  "offerId",
  "packageId",
  "reason",
  "reasonCode",
  "reasonLabel",
  "recommendation",
  "redactionVersion",
  "referralId",
  "referredById",
  "requestId",
  "reviewerIds",
  "reviewerNames",
  "scheduledAt",
  "score",
  "source",
  "stageId",
  "status",
  "supersedesOfferId",
  "taskId",
  "templateId",
  "thresholdMonths",
  "to",
  "toOwnerId",
  "toOwnerName",
  "toStageId",
  "type",
  "versionNumber",
  "via",
  "workflow",
] as const;

async function applicationIdsOf(executor: Executor, ref: CandidateRef): Promise<string[]> {
  const rows = await executor
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, ref.workspaceId),
        eq(applications.candidateId, ref.candidateId),
      ),
    );
  return rows.map((row) => row.id);
}

function linkedMessages(ref: CandidateRef, applicationIds: readonly string[]) {
  return and(
    eq(mailMessages.workspaceId, ref.workspaceId),
    or(
      eq(mailMessages.candidateId, ref.candidateId),
      applicationIds.length > 0
        ? inArray(mailMessages.applicationId, [...applicationIds])
        : undefined,
    ),
  );
}

/** The candidate's own mail threads; a thread filed under someone else is left alone. */
function linkedThreads(ref: CandidateRef, applicationIds: readonly string[]) {
  return and(
    eq(mailThreads.workspaceId, ref.workspaceId),
    or(
      eq(mailThreads.candidateId, ref.candidateId),
      and(
        isNull(mailThreads.candidateId),
        applicationIds.length > 0
          ? inArray(mailThreads.applicationId, [...applicationIds])
          : sql`false`,
      ),
    ),
  );
}

function stringField(value: unknown, key: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field ? field : null;
}

/**
 * Stored objects only these copies point at: application snapshot files and
 * mail attachments. Delete them before the rows, or nothing references them.
 */
export async function candidateCopyStorageKeys(ref: CandidateRef): Promise<string[]> {
  const applicationIds = await applicationIdsOf(db, ref);
  const [snapshots, attachments, messages, signatures] = await Promise.all([
    db
      .select({ snapshot: applications.snapshot })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, ref.workspaceId),
          eq(applications.candidateId, ref.candidateId),
        ),
      ),
    db
      .select({ storageKey: mailAttachments.storageKey })
      .from(mailAttachments)
      .innerJoin(mailMessages, eq(mailMessages.id, mailAttachments.messageId))
      .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
      .where(
        and(
          eq(mailAttachments.workspaceId, ref.workspaceId),
          or(linkedMessages(ref, applicationIds), linkedThreads(ref, applicationIds)),
        ),
      ),
    db
      .select({ attachments: candidateMessages.attachments })
      .from(candidateMessages)
      .where(
        and(
          eq(candidateMessages.workspaceId, ref.workspaceId),
          eq(candidateMessages.candidateId, ref.candidateId),
        ),
      ),
    extendedStorageKeys(ref),
  ]);

  const snapshotKeys = snapshots
    .flatMap((row) => [stringField(row.snapshot, "resumeUrl"), stringField(row.snapshot, "photoUrl")])
    .flatMap((url) => (url ? [workspaceStorageKeyFromUrl(ref.workspaceId, url)] : []));
  const attachmentKeys = [
    ...signatures,
    ...attachments.map((row) => row.storageKey),
    ...messages.flatMap((row) =>
      Array.isArray(row.attachments)
        ? row.attachments.map((attachment) => stringField(attachment, "storageKey"))
        : [],
    ),
  ].filter(
    (key) =>
      key?.startsWith(`workspaces/${ref.workspaceId}/`) ||
      key?.startsWith(`mailboxes/${ref.workspaceId}/`),
  );
  return [
    ...new Set([...snapshotKeys, ...attachmentKeys].filter((key): key is string => Boolean(key))),
  ];
}

/**
 * Every address this candidate used, lowercased. Read before the redaction. An
 * address another candidate record also has, or a teammate who once applied, is
 * left out: deleting by it would remove mail that is not about this candidate.
 */
async function addressesOnlyOf(tx: Tx, ref: CandidateRef): Promise<string[]> {
  const rows = (await tx.execute(sql`
    with own as (
      select lower(c."email") as email from "candidates" c
      where c."id" = ${ref.candidateId} and c."workspace_id" = ${ref.workspaceId}
      union
      select lower(a."snapshot"->>'email') from "applications" a
      where a."candidate_id" = ${ref.candidateId} and a."workspace_id" = ${ref.workspaceId}
    )
    select own.email from own
    where own.email is not null and own.email <> ''
      and not exists (
        select 1 from "candidates" other
        where other."workspace_id" = ${ref.workspaceId}
          and other."id" <> ${ref.candidateId}
          and lower(other."email") = own.email
      )
      and not exists (select 1 from "user" teammate where lower(teammate."email") = own.email)
  `)) as unknown as Array<{ email: string }>;
  return rows.map((row) => row.email);
}

/**
 * Documents an earlier anonymization already deleted: their activity entries
 * are still there, and only these records say they were the candidate's.
 */
async function deletedDocumentIdsOf(
  executor: Executor,
  ref: CandidateRef,
  offerIds: readonly string[],
): Promise<string[]> {
  const fromOffers =
    offerIds.length > 0
      ? await executor
          .select({ id: signatureEnvelopes.documentId })
          .from(signatureEnvelopes)
          .where(
            and(
              eq(signatureEnvelopes.workspaceId, ref.workspaceId),
              inArray(signatureEnvelopes.offerId, [...offerIds]),
            ),
          )
      : [];
  const fromTimeline = (await executor.execute(sql`
    select "metadata"->>'documentId' as id from "activity_events"
    where "workspace_id" = ${ref.workspaceId}
      and "entity_type" = 'candidate' and "entity_id" = ${ref.candidateId}
  `)) as unknown as Array<{ id: string | null }>;
  const ids = [...fromOffers, ...fromTimeline]
    .map((row) => row.id)
    .filter((id): id is string => /^[0-9a-f-]{36}$/i.test(id ?? ""));
  if (ids.length === 0) return [];
  const existing = await executor
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, ids));
  return ids.filter((id) => !existing.some((row) => row.id === id));
}

/** Every id a stored copy may use for this candidate. */
async function relatedRecordsOf(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
  knownDocumentIds: readonly string[],
) {
  const records = await teamRecordIds(executor, ref, applicationIds);
  const documentIds = [
    ...new Set([
      ...knownDocumentIds,
      ...(await deletedDocumentIdsOf(executor, ref, records.offerIds)),
    ]),
  ];
  return {
    records,
    documentIds,
    relatedIds: [ref.candidateId, ...applicationIds, ...records.all, ...documentIds],
  };
}

/**
 * Find, for a batch of candidates and before any transaction, the stored
 * payloads `clearCandidateCopies` has to clear for each of them.
 */
export async function findCandidatePayloads(
  refs: readonly CandidateRef[],
): Promise<Map<string, PayloadMatches>> {
  const targets = [];
  for (const ref of refs) {
    const applicationIds = await applicationIdsOf(db, ref);
    const targetsOf = (type: string, ids: readonly string[]) =>
      and(eq(documentAssociations.targetType, type), inArray(documentAssociations.targetId, [...ids]));
    const associated = await db
      .select({ id: documentAssociations.documentId })
      .from(documentAssociations)
      .where(
        and(
          eq(documentAssociations.workspaceId, ref.workspaceId),
          or(
            targetsOf("candidate", [ref.candidateId]),
            applicationIds.length > 0 ? targetsOf("application", applicationIds) : undefined,
          ),
        ),
      );
    const { relatedIds } = await relatedRecordsOf(
      db,
      ref,
      applicationIds,
      associated.map((row) => row.id),
    );
    targets.push({ ...ref, relatedIds });
  }
  return findPayloadMatches(targets);
}

/**
 * Clear every copy, inside the caller's transaction. Idempotent. Run it before
 * the candidate's own email is redacted. Throws when an application is open or
 * hired again, so nothing of a live process is lost.
 */
export async function clearCandidateCopies(
  tx: Tx,
  ref: CandidateRef & { documentIds?: readonly string[]; payloads: PayloadMatches },
): Promise<void> {
  const { candidateId, workspaceId } = ref;
  const locked = await tx
    .select({ id: applications.id, status: applications.status })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)))
    .for("update");
  if (locked.some((row) => row.status === "active" || row.status === "hired")) {
    throw new Error("The candidate has an open or hired application.");
  }
  const applicationIds = locked.map((row) => row.id);
  const addresses = await addressesOnlyOf(tx, ref);

  if (applicationIds.length > 0) {
    await tx
      .update(applications)
      .set({
        coverLetter: null,
        rejectionNote: null,
        // Attribution (campaign, referrer host) describes the channel, not the
        // person, and source metrics need it.
        snapshot: sql`case when ${applications.snapshot} ? 'attribution'
          then jsonb_build_object('attribution', ${applications.snapshot}->'attribution')
          else '{}'::jsonb end`,
        // Not an update of the application: keep the date metrics read.
        updatedAt: sql`${applications.updatedAt}`,
      })
      .where(inArray(applications.id, applicationIds));
    await tx
      .delete(applicationAnswers)
      .where(inArray(applicationAnswers.applicationId, applicationIds));
  }

  // Correspondence.
  await tx.delete(mailMessages).where(linkedMessages(ref, applicationIds));
  await tx.delete(mailThreads).where(linkedThreads(ref, applicationIds));
  await tx
    .delete(candidateMessages)
    .where(
      and(
        eq(candidateMessages.workspaceId, workspaceId),
        eq(candidateMessages.candidateId, candidateId),
      ),
    );

  // Portal access and what the portal told them.
  for (const table of [
    candidatePortalSessions,
    candidatePortalCredentials,
    candidatePortalCodes,
    candidatePortalPasskeys,
    candidatePortalChallenges,
    candidatePortalNotifications,
  ]) {
    await tx
      .delete(table)
      .where(and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId)));
  }
  if (addresses.length > 0) {
    await tx
      .delete(candidatePortalMagicLinks)
      .where(
        and(
          eq(candidatePortalMagicLinks.workspaceId, workspaceId),
          inArray(sql`lower(${candidatePortalMagicLinks.email})`, addresses),
        ),
      );
  }

  // Operational payloads carry the name and address next to the ids.
  const { records, documentIds, relatedIds } = await relatedRecordsOf(
    tx,
    ref,
    applicationIds,
    ref.documentIds ?? [],
  );
  const idPattern = relatedIds.join("|");
  const mentions = (payload: SQL) => sql`${payload} ~ ${idPattern}`;
  await tx
    .delete(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, workspaceId),
        or(
          mentions(sql`${emailOutbox.payload}::text`),
          // Quoted, so "ann@x.test" never matches "joann@x.test".
          ...addresses.map(
            (address) =>
              sql`position(${JSON.stringify(address)} in lower(${emailOutbox.payload}::text)) > 0`,
          ),
        ),
      ),
    );
  await tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.workspaceId, workspaceId),
        mentions(
          sql`(coalesce(${notifications.metadata}::text, '') || ' ' || coalesce(${notifications.href}, ''))`,
        ),
      ),
    );
  await tx
    .delete(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.workspaceId, workspaceId),
        mentions(sql`${webhookDeliveries.payload}::text`),
      ),
    );
  await tx
    .delete(slackDeliveries)
    .where(
      and(
        eq(slackDeliveries.workspaceId, workspaceId),
        mentions(sql`${slackDeliveries.payload}::text`),
      ),
    );
  await tx
    .delete(domainEventOutbox)
    .where(
      and(
        eq(domainEventOutbox.workspaceId, workspaceId),
        or(
          inArray(domainEventOutbox.aggregateId, relatedIds),
          mentions(sql`${domainEventOutbox.payload}::text`),
        ),
      ),
    );

  // The timeline stays (who moved what, when); names, notes and file names go.
  const retained = sql.join(
    RETAINED_ACTIVITY_METADATA_KEYS.map((key) => sql`${key}`),
    sql`, `,
  );
  await tx
    .update(activityEvents)
    .set({
      metadata: sql`(
        select coalesce(jsonb_object_agg(entry.key, entry.value), '{}'::jsonb)
        from jsonb_each(${activityEvents.metadata}) entry
        where entry.key in (${retained})
          -- On a document, the reason is what a signer or teammate typed.
          and not (${activityEvents.entityType} = 'document' and entry.key = 'reason')
      )`,
      updatedAt: sql`${activityEvents.updatedAt}`,
    })
    .where(
      and(
        eq(activityEvents.workspaceId, workspaceId),
        sql`jsonb_typeof(${activityEvents.metadata}) = 'object'`,
        or(
          and(eq(activityEvents.entityType, "candidate"), eq(activityEvents.entityId, candidateId)),
          applicationIds.length > 0
            ? and(
                eq(activityEvents.entityType, "application"),
                inArray(activityEvents.entityId, applicationIds),
              )
            : undefined,
          documentIds.length > 0
            ? and(
                eq(activityEvents.entityType, "document"),
                inArray(activityEvents.entityId, documentIds),
              )
            : undefined,
        ),
      ),
    );
  await clearAssessmentText(tx, ref, applicationIds, records.interviewIds);
  await clearExtendedCandidateData(
    tx,
    ref,
    applicationIds,
    records,
    relatedIds,
    ref.payloads,
  );
}
