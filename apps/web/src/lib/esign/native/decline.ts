import "server-only";

import { and, eq } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";

import {
  activityEvents,
  db,
  documents,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";
import { notify } from "@/features/comms/notify";

import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { documentAutomationContext } from "@/lib/esign/document-automation-context";
import { createLogger } from "@/lib/logger";
import { type NotificationCopy } from "@/features/notifications/copy";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";
import { insertNativeNotice, loadEnvelopeSender, loadEnvelopeSigners } from "./notices";
import type { NativeSigningTarget } from "./remote";

const log = createLogger("native-decline");

/**
 * A signer declines to sign. Ends the whole request (the document can be
 * edited and sent again), keeps signatures already collected in the audit
 * record, and tells the sender who declined and why.
 */
export async function declineNativeSignature(
  target: NativeSigningTarget,
  input: { reason: string | null; ipAddress?: string | null; userAgent?: string | null },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = await getTranslations("server.esign.decline");
  const now = new Date();
  const reason = input.reason?.trim().slice(0, 500) || null;
  const outcome = await db.transaction(async (tx) => {
    const [envelope] = await tx
      .select({ id: signatureEnvelopes.id, status: signatureEnvelopes.status })
      .from(signatureEnvelopes)
      .where(and(eq(signatureEnvelopes.id, target.envelopeId), eq(signatureEnvelopes.workspaceId, target.workspaceId)))
      .for("update")
      .limit(1);
    if (!envelope || envelope.status !== "sent") return null;
    const [recipient] = await tx
      .update(signatureRecipients)
      .set({ status: "declined", declinedAt: now, declinedReason: reason, updatedAt: now })
      .where(and(eq(signatureRecipients.id, target.recipientId), eq(signatureRecipients.status, "sent")))
      .returning({ id: signatureRecipients.id });
    if (!recipient) return null;
    await tx.update(signatureEnvelopes).set({ status: "declined", declinedAt: now, lastEventAt: now, lastEventKey: `native:${envelope.id}:declined`, updatedAt: now }).where(eq(signatureEnvelopes.id, envelope.id));
    await tx.update(documents).set({ signatureStatus: "declined", updatedAt: now }).where(and(eq(documents.id, target.documentId), eq(documents.workspaceId, target.workspaceId)));
    await tx.insert(signatureEvents).values({
      workspaceId: target.workspaceId,
      envelopeId: envelope.id,
      eventKey: `native:${envelope.id}:declined:${target.recipientId}`,
      eventType: "declined",
      generatedAt: now,
      payload: { recipientId: target.recipientId, routingOrder: target.routingOrder, reason, ipAddress: input.ipAddress ?? null, userAgent: input.userAgent ?? null },
      processedAt: now,
    });
    await tx.insert(activityEvents).values({
      workspaceId: target.workspaceId,
      actorId: null,
      entityType: "document",
      entityId: target.documentId,
      type: "document.signature_changed",
      metadata: { status: "declined", provider: "native", signer: target.name, reason },
    });
    const context = await documentAutomationContext(tx, target.workspaceId, target.documentId);
    const event = await persistDomainEvent(tx, {
      name: "document.signature_changed",
      workspaceId: target.workspaceId,
      aggregateType: "document",
      aggregateId: target.documentId,
      payload: { document: { id: target.documentId }, ...context, status: "declined", provider: "native", envelopeId: envelope.id },
    });

    const signers = await loadEnvelopeSigners(tx, target.workspaceId, envelope.id);
    const sender = await loadEnvelopeSender(tx, target.workspaceId, envelope.id);
    const signedBefore = signers.filter((row) => row.status === "signed").map((row) => ({ name: row.name, signedAt: row.signedAt?.toISOString() ?? null }));
    const outboxIds: string[] = [];
    if (sender?.email) {
      const id = await insertNativeNotice(tx, {
        workspaceId: target.workspaceId,
        envelopeId: envelope.id,
        recipientKey: sender.id,
        payload: {
          event: "declined",
          audience: "sender",
          recipientEmail: sender.email,
          recipientName: sender.name,
          documentName: target.documentName,
          actorName: target.name,
          reason,
          signedBefore,
          documentUrl: `/dashboard/documents/${target.documentId}`,
        },
      });
      if (id) outboxIds.push(id);
    }
    const [doc] = await tx.select({ ownerId: documents.ownerId, createdById: documents.createdById }).from(documents).where(eq(documents.id, target.documentId)).limit(1);
    const notifyUserId = doc?.ownerId ?? doc?.createdById ?? sender?.id ?? null;
    const copy: NotificationCopy = reason
      ? { key: "signatureDeclinedWithReason", values: { name: target.name, documentName: target.documentName, reason } }
      : { key: "signatureDeclined", values: { name: target.name, documentName: target.documentName } };
    if (notifyUserId) {
      await notify(
        {
          workspaceId: target.workspaceId,
          actorUserId: null,
          surface: "portal",
          event: {
            kind: "team",
            type: "documents_offers",
            candidateId: (context.candidate as { id: string } | undefined)?.id,
            audience: { members: [notifyUserId] },
          },
          notificationType: "document.signature_declined",
          title: t("notificationTitle"),
          body: reason
            ? t("notificationBodyWithReason", { name: target.name, documentName: target.documentName, reason })
            : t("notificationBody", { name: target.name, documentName: target.documentName }),
          href: `/dashboard/documents/${target.documentId}`,
          metadata: { documentId: target.documentId },
          copy,
          dedupeKey: `sig-declined-${envelope.id}`,
        },
        tx,
      );
    }
    return { event, context, outboxIds, envelopeId: envelope.id };
  });
  if (!outcome) return { ok: false, error: t("noLongerOpen") };

  try {
    if (outcome.outboxIds.length) await processEmailOutbox({ ids: outcome.outboxIds, workspaceId: target.workspaceId });
    await publishPersistedDomainEvents([outcome.event]);
    const { emitWebhookEvent } = await import("@/server/webhooks/emit");
    await emitWebhookEvent(target.workspaceId, "document.signature_changed", {
      document: { id: target.documentId },
      ...outcome.context,
      status: "declined",
      provider: "native",
      envelopeId: outcome.envelopeId,
    }, { skipDomainEvent: true, eventId: outcome.event.eventId });
  } catch (error) {
    log.error({ error, documentId: target.documentId }, "native decline follow-up failed after commit");
  }
  return { ok: true };
}
