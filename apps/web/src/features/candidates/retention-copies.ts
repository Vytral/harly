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
  candidates,
  db,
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

import { workspaceStorageKeyFromUrl } from "./lifecycle/storage-key";
import { anonymizationStorageKeys, anonymizeDomains } from "./lifecycle/registry";
import { mergedIdsOf } from "./lifecycle/context";
import { candidateDocuments } from "./retention-documents";
import {
  clearAssessmentText,
  clearExtendedCandidateData,
  extendedStorageKeys,
  findPayloadMatches,
  teamRecordIds,
  type PayloadMatches,
} from "./retention-team-text";
import type { ChatPerson } from "./retention-chats";
import { redactHoldRecords } from "./retention-holds";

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
  "documentsRetained",
  "dueAt",
  "emailSent",
  "envelopeId",
  "featured",
  "from",
  "fromOwnerId",
  "fromStageId",
  "hiredApplicationId",
  "hiredJobId",
  "holdId",
  "interviewId",
  "jobId",
  "jobTitle",
  "mentionedName",
  "mentionedUserId",
  "mergedCandidateId",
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
  "retainedReasons",
  "reviewerIds",
  "reviewerNames",
  "scheduledAt",
  "score",
  "settled",
  "signatureEnvelopeId",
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
export async function candidateCopyStorageKeys(
  ref: CandidateRef,
  executor: Executor = db,
): Promise<string[]> {
  const applicationIds = await applicationIdsOf(executor, ref);
  const [snapshots, attachments, messages, signatures] = await Promise.all([
    executor
      .select({ snapshot: applications.snapshot })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, ref.workspaceId),
          eq(applications.candidateId, ref.candidateId),
        ),
      ),
    executor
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
    executor
      .select({ attachments: candidateMessages.attachments })
      .from(candidateMessages)
      .where(
        and(
          eq(candidateMessages.workspaceId, ref.workspaceId),
          eq(candidateMessages.candidateId, ref.candidateId),
        ),
      ),
    extendedStorageKeys(ref, executor),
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
  const newer = await anonymizationStorageKeys({
    ...ref,
    executor,
    applicationIds,
    addresses: await addressesOnlyOf(executor, ref),
  });
  return [
    ...new Set([...snapshotKeys, ...attachmentKeys, ...newer].filter((key): key is string => Boolean(key))),
  ];
}

/**
 * Every address this candidate used, lowercased. Read before the redaction. An
 * address another candidate record also has, or a teammate who once applied, is
 * left out: deleting by it would remove mail that is not about this candidate.
 */
export async function addressesOnlyOf(tx: Executor, ref: CandidateRef): Promise<string[]> {
  const rows = (await tx.execute(sql`
    with own as (
      select lower(c."email") as email from "candidates" c
      where c."id" = ${ref.candidateId} and c."workspace_id" = ${ref.workspaceId}
      union
      select lower(a."snapshot"->>'email') from "applications" a
      where a."candidate_id" = ${ref.candidateId} and a."workspace_id" = ${ref.workspaceId}
      union
      -- Addresses they changed away from in the portal.
      select lower(e."metadata"->>'previousEmail') from "activity_events" e
      where e."workspace_id" = ${ref.workspaceId} and e."entity_type" = 'candidate'
        and e."entity_id" = ${ref.candidateId} and e."type" = 'candidate.email_changed'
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

/** The names duplicates had, which the merge entry keeps until it is cleared. */
async function mergedNamesOf(executor: Executor, ref: CandidateRef): Promise<ChatPerson["names"]> {
  const rows = (await executor.execute(sql`
    select "metadata"->>'mergedCandidateName' as name from "activity_events"
    where "workspace_id" = ${ref.workspaceId} and "entity_type" = 'candidate'
      and "entity_id" = ${ref.candidateId} and "type" = 'candidate.merged'
  `)) as unknown as Array<{ name: string | null }>;
  return rows.flatMap(({ name }) => {
    const [firstName, ...rest] = (name ?? "").trim().split(/\s+/);
    return firstName ? [{ firstName, lastName: rest.join(" ") || null }] : [];
  });
}

/**
 * Who the candidate is, for finding mentions of them: the ids of their records
 * and, while retention has not erased them yet, their addresses, phones and names.
 */
export async function personOf(
  executor: Executor,
  ref: CandidateRef,
  relatedIds: readonly string[],
): Promise<ChatPerson> {
  const [row] = await executor
    .select()
    .from(candidates)
    .where(and(eq(candidates.id, ref.candidateId), eq(candidates.workspaceId, ref.workspaceId)));
  const snapshots = await executor
    .select({ snapshot: applications.snapshot })
    .from(applications)
    .where(and(eq(applications.workspaceId, ref.workspaceId), eq(applications.candidateId, ref.candidateId)));
  const profiles = [
    ...(row && !row.anonymizedAt ? [row] : []),
    ...snapshots.map((entry) => entry.snapshot as Record<string, unknown>),
  ];
  const names = profiles.flatMap((profile) => {
    const firstName = stringField(profile, "firstName");
    const lastName = stringField(profile, "lastName");
    return firstName || lastName ? [{ firstName, lastName }] : [];
  });
  return {
    ids: relatedIds,
    emails: await addressesOnlyOf(executor, ref).then((emails) =>
      emails.filter((email) => !email.endsWith("@anonymized.invalid")),
    ),
    phones: profiles.flatMap((profile) => stringField(profile, "phone") ?? []),
    names: [...names, ...(await mergedNamesOf(executor, ref))],
  };
}

/** Every id a stored copy may use for this candidate. */
export async function relatedRecordsOf(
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
    relatedIds: [
      ref.candidateId,
      ...(await mergedIdsOf(executor, ref)),
      ...applicationIds,
      ...records.all,
      ...documentIds,
    ],
  };
}

export async function candidateOwnedIds(executor: Executor, ref: CandidateRef) {
  const applicationIds = await applicationIdsOf(executor, ref);
  const { offerIds } = await teamRecordIds(executor, ref, applicationIds);
  return { applicationIds, offerIds };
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
    const owned = await candidateOwnedIds(db, ref);
    const found = await candidateDocuments(db, ref, owned);
    const { relatedIds } = await relatedRecordsOf(db, ref, owned.applicationIds, [
      ...found.erase,
      ...found.keep.map((row) => row.id),
    ]);
    const person = await personOf(db, ref, relatedIds);
    targets.push({ ...ref, terms: [...relatedIds, ...person.emails] });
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
  // Read before anything below erases where it comes from.
  const person = await personOf(tx, ref, relatedIds);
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
        // A workflow alert can name them and carry only its run's id.
        sql`(coalesce(${notifications.metadata}::text, '') || ' ' || coalesce(${notifications.href}, '')) ~ ${[...relatedIds, ...ref.payloads.workflowRuns].join("|")}`,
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
          // An inbound webhook names them only by their address.
          ...addresses.map(
            (address) =>
              sql`position(${JSON.stringify(address)} in lower(${domainEventOutbox.payload}::text)) > 0`,
          ),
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
  await redactHoldRecords(tx, workspaceId, documentIds, person);
  await clearAssessmentText(tx, ref, applicationIds, records.interviewIds);
  await clearExtendedCandidateData(
    tx,
    ref,
    applicationIds,
    records,
    relatedIds,
    ref.payloads,
    person,
  );
  // The tables each domain of `lifecycle/` clears on its own.
  await anonymizeDomains({ tx, workspaceId, candidateId, applicationIds, addresses, relatedIds, person });
}
