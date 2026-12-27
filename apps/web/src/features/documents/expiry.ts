import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { insertNativeNotice, loadEnvelopeSender, loadEnvelopeSigners } from "@/lib/esign/native/notices";

import {
  activityEvents,
  db,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";
import { notify } from "@/features/comms/notify";
import { documentAutomationContext } from "@/lib/esign/document-automation-context";

const BATCH_SIZE = 200;

type ExpiredDocument = {
  id: string;
  workspaceId: string;
  name: string;
  ownerId: string | null;
  createdById: string | null;
  // bigint columns arrive as strings from the driver.
  expiresAtMs: string | number;
  signatureStatus: string;
  signatureProvider: string | null;
  signatureEnvelopeRefId: string | null;
};

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Record that a document passed its `expiresAt` date: a `document.expired`
 * activity event and one owner notification. The document's signature status is
 * never touched here, because signature state and validity are separate
 * concerns. The notification key carries the date so renewing a document and
 * letting it lapse again alerts again.
 */
async function recordDocumentLapsed(
  tx: DatabaseTransaction,
  doc: ExpiredDocument,
  reason: "validity" | "signing_window",
) {
  await tx.insert(activityEvents).values({
    workspaceId: doc.workspaceId,
    actorId: null,
    entityType: "document",
    entityId: doc.id,
    type: "document.expired",
    metadata: { name: doc.name, reason },
  });

  const recipientId = doc.ownerId ?? doc.createdById;
  if (!recipientId) return;
  const about = await documentAutomationContext(tx, doc.workspaceId, doc.id);
  await notify(
    {
      workspaceId: doc.workspaceId,
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        type: "documents_offers",
        candidateId: (about.candidate as { id: string } | undefined)?.id,
        audience: { members: [recipientId] },
      },
      notificationType: "document.expired",
      title: "Document expired",
      body: `"${doc.name}" passed its expiration date and needs review.`,
      href: `/dashboard/documents/${doc.id}`,
      metadata: { documentId: doc.id, reason },
      copy: { key: "documentExpired", values: { documentName: doc.name } },
      dedupeKey: `doc-expired-${doc.id}-${doc.expiresAtMs}`,
    },
    tx,
  );
}

/**
 * Two separate system transitions, both keyed on `documents.expires_at`:
 *
 * 1. A native signing request that is still `pending` when its signing link
 *    window lapses becomes `signatureStatus: "expired"` (its envelope and
 *    recipients expire with it). An in-flight DocuSeal envelope's expiry is
 *    still owned by its webhook/reconciliation cron. This bypasses the
 *    manual-edit immutability guard in `saveDocumentSignature` the same way
 *    the DocuSeal webhook does: it is a system transition, not a user edit.
 * 2. A document whose real-world validity lapsed (unsigned or signed) keeps its
 *    signature status. The lapse is recorded once per expiry date as a
 *    `document.expired` activity event plus an owner notification; readers
 *    derive "lapsed" from `expiresAt` being in the past.
 */
export async function expireOverdueDocuments(database: typeof db = db): Promise<{
  expired: number;
  lapsed: number;
  documents: Array<{ workspaceId: string; documentId: string }>;
}> {
  const noticeOutboxIds: Array<{ workspaceId: string; id: string }> = [];
  const { rows, lapsed } = await database.transaction(async (tx) => {
    const rows = (await tx.execute(sql`
    with due as (
      select "id", "workspace_id", "name", "owner_id", "created_by_id", "expires_at",
        "signature_status", "signature_provider", "signature_envelope_ref_id"
      from "documents"
      where "status" = 'active'
        and "expires_at" is not null
        and "expires_at" <= now()
        and "signature_status" = 'pending'
        and "signature_provider" = 'native'
      order by "expires_at" asc
      limit ${BATCH_SIZE}
    ), updated as (
      update "documents" as d
      set "signature_status" = 'expired', "updated_at" = now()
      from due
      where d."id" = due."id"
      returning d."id" as "id"
    )
    select due."id" as "id", due."workspace_id" as "workspaceId", due."name" as "name",
      due."owner_id" as "ownerId", due."created_by_id" as "createdById",
      (extract(epoch from due."expires_at") * 1000)::bigint as "expiresAtMs",
      due."signature_status" as "signatureStatus", due."signature_provider" as "signatureProvider",
      due."signature_envelope_ref_id" as "signatureEnvelopeRefId"
    from due
    inner join updated on updated."id" = due."id"
    `)) as unknown as ExpiredDocument[];

    for (const doc of rows) {
      await recordDocumentLapsed(tx, doc, "signing_window");
      if (doc.signatureEnvelopeRefId) {
        const now = new Date();
        const [envelope] = await tx
          .update(signatureEnvelopes)
          .set({
            status: "expired",
            lastEventAt: now,
            lastEventKey: `native:${doc.signatureEnvelopeRefId}:expired`,
            updatedAt: now,
          })
          .where(and(
            eq(signatureEnvelopes.id, doc.signatureEnvelopeRefId),
            eq(signatureEnvelopes.workspaceId, doc.workspaceId),
          ))
          .returning({ id: signatureEnvelopes.id });
        if (envelope) {
          // Tell the signer whose link lapsed (and the sender) what happened.
          const signers = await loadEnvelopeSigners(tx, doc.workspaceId, doc.signatureEnvelopeRefId);
          const sender = await loadEnvelopeSender(tx, doc.workspaceId, doc.signatureEnvelopeRefId);
          const signedBefore = signers.filter((row) => row.status === "signed").map((row) => ({ name: row.name, signedAt: row.signedAt?.toISOString() ?? null }));
          for (const signer of signers.filter((row) => row.status === "sent")) {
            const base = { workspaceId: doc.workspaceId, envelopeId: doc.signatureEnvelopeRefId, recipientKey: signer.id };
            const toSigner = await insertNativeNotice(tx, { ...base, payload: { event: "expired", audience: "signer", recipientEmail: signer.email, recipientName: signer.name, documentName: doc.name, signedBefore } });
            if (toSigner) noticeOutboxIds.push({ workspaceId: doc.workspaceId, id: toSigner });
            if (sender?.email) {
              const toSender = await insertNativeNotice(tx, { ...base, recipientKey: `${sender.id}:${signer.id}`, payload: { event: "expired", audience: "sender", recipientEmail: sender.email, recipientName: sender.name, documentName: doc.name, actorName: signer.name, signedBefore } });
              if (toSender) noticeOutboxIds.push({ workspaceId: doc.workspaceId, id: toSender });
            }
          }
          await tx
            .update(signatureRecipients)
            .set({ status: "expired", updatedAt: now })
            .where(and(
              eq(signatureRecipients.workspaceId, doc.workspaceId),
              eq(signatureRecipients.envelopeId, doc.signatureEnvelopeRefId),
              eq(signatureRecipients.status, "sent"),
            ));
          await tx
            .insert(signatureEvents)
            .values({
              workspaceId: doc.workspaceId,
              envelopeId: doc.signatureEnvelopeRefId,
              eventKey: `native:${doc.signatureEnvelopeRefId}:expired`,
              eventType: "envelope_expired",
              generatedAt: now,
              payload: { source: "native_expiry_cron", documentId: doc.id },
              processedAt: now,
            })
            .onConflictDoNothing();
        }
      }
    }

    // Validity lapse: only documents without an `expired` event newer than
    // their current expiry date, so each lapse is recorded exactly once.
    const lapsedRows = (await tx.execute(sql`
    select d."id" as "id", d."workspace_id" as "workspaceId", d."name" as "name",
      d."owner_id" as "ownerId", d."created_by_id" as "createdById",
      (extract(epoch from d."expires_at") * 1000)::bigint as "expiresAtMs",
      d."signature_status" as "signatureStatus", d."signature_provider" as "signatureProvider",
      d."signature_envelope_ref_id" as "signatureEnvelopeRefId"
    from "documents" as d
    where d."status" = 'active'
      and d."expires_at" is not null
      and d."expires_at" <= now()
      and d."signature_status" in ('unsigned', 'signed')
      and not exists (
        select 1 from "activity_events" as e
        where e."entity_type" = 'document'
          and e."entity_id" = d."id"
          and e."type" = 'document.expired'
          and e."created_at" >= d."expires_at"
      )
    order by d."expires_at" asc
    limit ${BATCH_SIZE}
    `)) as unknown as ExpiredDocument[];
    for (const doc of lapsedRows) await recordDocumentLapsed(tx, doc, "validity");
    return { rows, lapsed: lapsedRows.length };
  });

  for (const notice of noticeOutboxIds) {
    await processEmailOutbox({ ids: [notice.id], workspaceId: notice.workspaceId }).catch(() => undefined);
  }

  return {
    expired: rows.length,
    lapsed,
    documents: rows.map((row) => ({ workspaceId: row.workspaceId, documentId: row.id })),
  };
}
