import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import {
  db,
  documents,
  documentVersions,
  signatureArtifacts,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";
import {
  CURRENT_OFFER_DOCUMENT_TARGET_TYPES,
  OFFER_DOCUMENT_TARGET_TYPES,
  SUPERSEDED_OFFER_LETTER_TARGET_TYPE,
} from "@harly/db/document-targets";

import { VOIDED_PARTIAL_KIND } from "@/lib/esign/native/void";
import { WORKING_DOCUMENT_KIND } from "@/lib/esign/native/working-pdf";

import { detachLiftedHolds } from "./retention-holds";

/**
 * Which of a candidate's documents retention erases. A document somebody
 * signed, and the document of an accepted offer, is evidence of an agreement:
 * it stays, with its files, envelope, signers and events.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
type CandidateRef = { candidateId: string; workspaceId: string };
type Owned = { applicationIds: readonly string[]; offerIds: readonly string[] };

export type RetentionReason =
  | "manual_attestation"
  | "signed"
  | "partially_signed"
  | "accepted_offer"
  | "kept_earlier";

/** Shown in place of a kept document's name, which usually names the person. */
export const RETAINED_NAME = "Retained document";

const list = (ids: readonly string[]) => sql`string_to_array(${ids.join(",")}, ',')::uuid[]`;

/** For `target_type in (…)`. */
export const targetTypes = (types: readonly string[]) =>
  sql.join(types.map((type) => sql`${type}`), sql`, `);

/**
 * Documents filed under the candidate or an application, and documents filed
 * only under their offers (an offer letter). A file also attached to a job, the
 * workspace or somebody else's record is not theirs through the offer.
 * Retention and permanent deletion both take exactly these.
 */
export async function candidateDocumentIds(
  executor: Executor,
  ref: CandidateRef,
  owned: Owned,
  createdBefore: Date | null = null,
): Promise<string[]> {
  const theirs = (alias: string) => sql`coalesce(
    (${sql.raw(alias)}."target_type" = 'candidate' and ${sql.raw(alias)}."target_id" = ${ref.candidateId}::uuid)
    or (${sql.raw(alias)}."target_type" = 'application' and ${sql.raw(alias)}."target_id" = any(${list(owned.applicationIds)}))
    or (${sql.raw(alias)}."target_type" in (${targetTypes(OFFER_DOCUMENT_TARGET_TYPES)}) and ${sql.raw(alias)}."target_id" = any(${list(owned.offerIds)})),
    false)`;
  const rows = (await executor.execute(sql`
    select distinct da."document_id" as id
    from "document_associations" da
    inner join "documents" d on d."id" = da."document_id"
    where da."workspace_id" = ${ref.workspaceId}
      and ${createdBefore ? sql`d."created_at" <= ${createdBefore.toISOString()}::timestamptz` : sql`true`}
      and ${theirs("da")}
      and (
        da."target_type" not in (${targetTypes(OFFER_DOCUMENT_TARGET_TYPES)})
        or not exists (
          select 1 from "document_associations" other
          where other."document_id" = da."document_id" and not ${theirs("other")}
        )
      )
  `)) as unknown as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/**
 * Envelopes a document was ever sent in, including ones it no longer points at:
 * voiding clears the pointer and leaves the signatures. Each route is its own
 * branch so none compares every document with every envelope.
 */
function envelopesOf(ref: CandidateRef, ids: readonly string[]) {
  const theirs = sql`
    select "id", "signature_envelope_ref_id", "signature_envelope_id" from "documents"
    where "workspace_id" = ${ref.workspaceId} and "id" = any(${list(ids)})`;
  return sql`
    select link.doc, e."id" as envelope, e."status" as status, e."offer_id" as offer_id
    from (
      select d."id" as doc, x."id" as envelope from (${theirs}) d
        inner join "signature_envelopes" x on x."workspace_id" = ${ref.workspaceId} and x."document_id" = d."id"
      union select d."id", d."signature_envelope_ref_id" from (${theirs}) d
      union select d."id", x."id" from (${theirs}) d
        inner join "signature_envelopes" x on x."workspace_id" = ${ref.workspaceId} and x."provider_envelope_id" = d."signature_envelope_id"
      -- A native request is named after its document, also once the document
      -- no longer points at it (a replaced offer letter).
      union select d."id", x."id" from (${theirs}) d
        inner join "signature_envelopes" x on x."workspace_id" = ${ref.workspaceId} and x."provider" = 'native'
          and x."provider_envelope_id" = 'native:' || d."id"::text
      union select a."document_id", a."envelope_id" from "signature_artifacts" a
        where a."workspace_id" = ${ref.workspaceId} and a."document_id" = any(${list(ids)})
      union select ev."entity_id", x."id" from "activity_events" ev
        inner join "signature_envelopes" x on x."workspace_id" = ev."workspace_id"
          and x."id"::text = coalesce(ev."metadata"->>'envelopeId', ev."metadata"->>'signatureEnvelopeId')
        where ev."entity_type" = 'document' and ev."entity_id" = any(${list(ids)})
    ) link
    inner join "signature_envelopes" e on e."id" = link.envelope`;
}

export type CandidateDocuments = {
  erase: string[];
  keep: Array<{ id: string; reason: RetentionReason }>;
  /** Files of erased documents. */
  eraseKeys: string[];
  /** Files a kept document, its envelope or its certificate points at. */
  keepKeys: Set<string>;
};

export async function candidateDocuments(
  executor: Executor,
  ref: CandidateRef,
  owned: Owned,
  createdBefore: Date | null = null,
): Promise<CandidateDocuments> {
  const ids = await candidateDocumentIds(executor, ref, owned, createdBefore);
  if (ids.length === 0) return { erase: [], keep: [], eraseKeys: [], keepKeys: new Set() };

  const rows = (await executor.execute(sql`
    with env as (${envelopesOf(ref, ids)})
    select d."id" as id, case
      when d."manual_signed_at" is not null or d."manual_signed_by_id" is not null then 'manual_attestation'
      when d."signature_status" = 'signed'
        or exists (select 1 from env where env.doc = d."id" and env.status = 'completed')
        or exists (select 1 from "signature_artifacts" a where a."document_id" = d."id" and a."kind" = 'signed_document')
        then 'signed'
      when exists (
          select 1 from env inner join "signature_recipients" r on r."envelope_id" = env.envelope
          where env.doc = d."id" and (r."status" = 'signed' or r."signed_at" is not null)
        )
        or exists (
          select 1 from env inner join "signature_events" s on s."envelope_id" = env.envelope
          where env.doc = d."id" and s."event_type" = 'form.completed'
        )
        then 'partially_signed'
      when not exists (
          select 1 from "document_associations" da
          where da."document_id" = d."id" and da."target_type" = ${SUPERSEDED_OFFER_LETTER_TARGET_TYPE}
        ) and exists (
          select 1 from "offers" o
          where o."workspace_id" = d."workspace_id" and o."candidate_id" = ${ref.candidateId}::uuid and o."status" = 'accepted'
            and (
              o."esign_submission_id" = d."signature_envelope_id"
              or exists (select 1 from "document_associations" da where da."document_id" = d."id" and da."target_type" in (${targetTypes(CURRENT_OFFER_DOCUMENT_TARGET_TYPES)}) and da."target_id" = o."id")
              or exists (select 1 from env where env.doc = d."id" and (env.offer_id = o."id" or env.envelope = o."signature_envelope_ref_id"))
            )
        ) then 'accepted_offer'
      -- Only retention gives this name, to what it kept. The evidence that
      -- decided it may no longer be traceable to the document.
      when d."name" = ${RETAINED_NAME} and d."original_name" ~ '^retained-document(\\.[A-Za-z0-9]{1,5})?$'
        then 'kept_earlier'
    end as reason
    from "documents" d
    where d."workspace_id" = ${ref.workspaceId} and d."id" = any(${list(ids)})
  `)) as unknown as Array<{ id: string; reason: RetentionReason | null }>;

  const keep = rows.flatMap((row) => (row.reason ? [{ id: row.id, reason: row.reason }] : []));
  const erase = rows.filter((row) => !row.reason).map((row) => row.id);

  const keysOf = async (documentIds: string[]) => {
    if (documentIds.length === 0) return [];
    const [current, versions] = await Promise.all([
      executor.select({ key: documents.storageKey }).from(documents).where(inArray(documents.id, documentIds)),
      executor
        .select({ key: documentVersions.storageKey })
        .from(documentVersions)
        .where(inArray(documentVersions.documentId, documentIds)),
    ]);
    return [...current, ...versions].map((row) => row.key);
  };
  const keepKeys = new Set(await keysOf(keep.map((row) => row.id)));
  if (keep.length > 0) {
    // Certificates hang off the envelope, not the document.
    const artifacts = (await executor.execute(sql`
      with env as (${envelopesOf(ref, keep.map((row) => row.id))})
      select a."storage_key" as key from "signature_artifacts" a
      where a."envelope_id" in (select envelope from env) or a."document_id" = any(${list(keep.map((row) => row.id))})
    `)) as unknown as Array<{ key: string }>;
    for (const row of artifacts) keepKeys.add(row.key);
  }
  return { erase, keep, eraseKeys: await keysOf(erase), keepKeys };
}

/**
 * Signature requests of an offer of theirs. A DocuSeal offer has no document
 * until it is signed, so its request is only reachable through the offer.
 */
function offerEnvelopesOf(ref: CandidateRef, offerIds: readonly string[]) {
  return sql`
    select e."id" as envelope from "signature_envelopes" e
    where e."workspace_id" = ${ref.workspaceId} and (
      e."offer_id" = any(${list(offerIds)})
      or e."id" in (select o."signature_envelope_ref_id" from "offers" o where o."id" = any(${list(offerIds)}))
      or (e."provider" = 'docuseal' and e."provider_envelope_id" in (
        select o."esign_submission_id" from "offers" o where o."id" = any(${list(offerIds)})
      ))
      or (e."kind" = 'offer' and e."id" in (
        select r."envelope_id" from "signature_recipients" r
        where r."workspace_id" = ${ref.workspaceId} and r."client_user_id" = ${ref.candidateId}
      ))
    )`;
}

/**
 * End signature requests still open on these documents and offers, so nobody
 * is reminded or asked to sign. What was already signed stays as it is. A
 * DocuSeal request is archived there by the reconciliation job, which is told
 * to do it on its next run.
 */
async function closeOpenSignatures(
  tx: Tx,
  ref: CandidateRef,
  ids: readonly string[],
  offerIds: readonly string[],
) {
  const found = (await tx.execute(sql`
    with env as (${envelopesOf(ref, ids)}),
    theirs as (select envelope from env union ${offerEnvelopesOf(ref, offerIds)})
    select e."id" as envelope, e."provider" as provider, e."status" as status
    from theirs inner join "signature_envelopes" e on e."id" = theirs.envelope
    where e."status" in ('created', 'sent', 'delivered')
      -- Voided without a reason: not yet marked as closed by Harly. Once is enough.
      or (e."status" = 'voided' and e."provider" = 'docuseal' and e."void_reason" is null)
  `)) as unknown as Array<{ envelope: string; provider: string; status: string }>;
  const now = new Date();
  for (const { envelope, provider, status } of found) {
    if (status === "voided") {
      await tx
        .update(signatureEnvelopes)
        .set({ voidReason: "data_retention", nextReconcileAt: now, updatedAt: now })
        .where(eq(signatureEnvelopes.id, envelope));
      continue;
    }
    const archive = provider === "docuseal"
      ? { nextReconcileAt: now, reconcileAttempts: 0, reconcileError: null }
      : {};
    await tx
      .update(signatureEnvelopes)
      .set({
        status: "voided",
        voidedAt: now,
        // A reason marks it as voided by Harly: nothing is copied back from the provider.
        voidReason: sql`coalesce(${signatureEnvelopes.voidReason}, 'data_retention')`,
        ...archive,
        updatedAt: now,
      })
      .where(eq(signatureEnvelopes.id, envelope));
    await tx
      .update(signatureRecipients)
      .set({ status: "voided", updatedAt: now })
      .where(and(eq(signatureRecipients.envelopeId, envelope), sql`${signatureRecipients.status} <> 'signed'`));
    await tx
      .update(signatureArtifacts)
      .set({ kind: VOIDED_PARTIAL_KIND })
      .where(and(eq(signatureArtifacts.envelopeId, envelope), eq(signatureArtifacts.kind, WORKING_DOCUMENT_KIND)));
    await tx
      .insert(signatureEvents)
      .values({
        workspaceId: ref.workspaceId,
        envelopeId: envelope,
        eventKey: `retention:${envelope}:voided`,
        eventType: "voided",
        generatedAt: now,
        // Says whose it was, for a signature that reaches DocuSeal before the archive does.
        payload: { reason: "data_retention", candidateId: ref.candidateId },
        processedAt: now,
      })
      .onConflictDoNothing();
  }
}

/**
 * Record on each envelope which kept document it was sent for. A request voided
 * on 0.2.x left that only in an activity entry.
 */
async function linkKeptEnvelopes(tx: Tx, ref: CandidateRef, ids: readonly string[]) {
  await tx.execute(sql`
    with env as (${envelopesOf(ref, ids)})
    update "signature_envelopes" e set "document_id" = link.doc
    from (select distinct on (envelope) envelope, doc from env order by envelope, doc) link
    where e."id" = link.envelope and e."document_id" is null
  `);
}

/** Erase what is not evidence and take the person's name off what is. */
export async function applyDocumentRetention(
  tx: Tx,
  ref: CandidateRef,
  found: CandidateDocuments,
  offerIds: readonly string[],
) {
  const all = [...found.erase, ...found.keep.map((row) => row.id)];
  const kept = found.keep.map((row) => row.id);
  if (kept.length > 0) await linkKeptEnvelopes(tx, ref, kept);
  await closeOpenSignatures(tx, ref, all, offerIds);
  if (found.erase.length > 0) {
    await detachLiftedHolds(tx, ref.workspaceId, found.erase);
    await tx.delete(documents).where(inArray(documents.id, found.erase));
  }
  if (kept.length > 0) {
    await tx
      .update(documents)
      .set({
        name: RETAINED_NAME,
        originalName: sql`'retained-document' || coalesce(substring(${documents.originalName} from '\\.[A-Za-z0-9]{1,5}$'), '')`,
        signatureStatus: sql`case when ${documents.signatureStatus} = 'pending' then 'unsigned' else ${documents.signatureStatus} end`,
        signatureUrl: null,
        updatedAt: sql`${documents.updatedAt}`,
      })
      .where(inArray(documents.id, kept));
  }
}

/** Counts for the activity entry: how many documents stayed, and why. */
export function retentionSummary(found: CandidateDocuments) {
  const reasons: Partial<Record<RetentionReason, number>> = {};
  for (const { reason } of found.keep) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return { documentsDeleted: found.erase.length, documentsRetained: found.keep.length, retainedReasons: reasons };
}
