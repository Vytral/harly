import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";

import {
  db,
  offers,
  signatureEnvelopes,
  signatureEvents,
  signatureRecipients,
} from "@harly/db";

import { createLogger } from "@/lib/logger";
import { BodyTooLargeError, rateLimitWebhookIp, readBodyWithLimit } from "@/lib/webhook-request";
import { getWorkspaceDocusealWebhookSecret } from "@/lib/esign/config";
import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { applyOfferSignatureOutcome } from "@/features/offers/signature-decision";
import { freshEsignContext, getSubmission } from "@/lib/esign/client";
import { syncDocumentsForEnvelope } from "@/lib/esign/webhook-sync";
import {
  canAdvanceSignatureEnvelope,
  eventForDocusealWebhook,
  signatureEnvelopeStatusForEvent,
  type SignatureEnvelopeStatus,
} from "@/lib/esign/signature-state";
import {
  isVerifiedDocusealTerminalEvent,
  verifyDocusealWebhookAuth,
  webhookEventKey,
  webhookMetadata,
  webhookSubmissionId,
  webhookSubmissionStatus,
  type DocusealWebhookEvent,
} from "@/lib/esign/webhook";

const log = createLogger("api-docuseal-webhook");

export const runtime = "nodejs";

/**
 * POST /api/integrations/docuseal/webhook?ws=<workspaceId>
 *
 * DocuSeal posts submission/form status here (configured in the DocuSeal admin
 * webhook settings, one URL per workspace with its own secret). Authorization
 * is the per-workspace secret in a header, or a body HMAC keyed with it (see
 * verifyDocusealWebhookAuth). We:
 *  1. Verify header/body authentication against the workspace's stored value.
 *  2. Parse the JSON payload; resolve the submission id.
 *  3. Dedupe by (submissionId, eventType, timestamp) via signature_events.
 *  4. Advance the envelope + recipients monotonically.
 *  5. On terminal events, verify the live provider submission before syncing
 *     documents or changing an offer decision.
 */
/** DocuSeal event payloads are small JSON documents. */
const MAX_DOCUSEAL_WEBHOOK_BYTES = 1024 * 1024;

export async function POST(request: NextRequest) {
  const throttled = await rateLimitWebhookIp(request, "docuseal");
  if (throttled) return throttled;

  const workspaceId = request.nextUrl.searchParams.get("ws");
  if (!workspaceId) {
    return NextResponse.json({ error: "Missing workspace." }, { status: 400 });
  }

  // An unknown workspace, an unconfigured one and a wrong secret all answer
  // identically, so this endpoint does not reveal which workspace ids exist.
  const rejected = () => NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  let rawBody: string;
  try {
    rawBody = await readBodyWithLimit(request, MAX_DOCUSEAL_WEBHOOK_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Could not read request." }, { status: 400 });
  }

  const webhookSecret = await getWorkspaceDocusealWebhookSecret(workspaceId);
  if (!webhookSecret) return rejected();
  const authorization = request.headers.get("authorization");
  const bearerSecret = authorization?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
  if (
    !verifyDocusealWebhookAuth({
      rawBody,
      signature:
        request.headers.get("x-docuseal-signature") ??
        request.headers.get("x-docuseal-signature-256"),
      sharedSecret: request.headers.get("x-docuseal-secret") ?? bearerSecret,
      expectedSecret: webhookSecret,
    })
  ) {
    return rejected();
  }

  let event: DocusealWebhookEvent;
  try {
    event = JSON.parse(rawBody) as DocusealWebhookEvent;
  } catch (err) {
    log.error(err, "docuseal webhook JSON parse failed");
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const eventType = event.event_type ?? "";
  const submissionId = webhookSubmissionId(event);
  if (!submissionId) {
    return NextResponse.json({ ok: true, skipped: "no submissionId" });
  }

  // Secondary integrity check: the submitter metadata workspaceId (when present)
  // must match the ?ws= owner.
  const metaWorkspaceId = webhookMetadata(event, "workspaceId");
  if (metaWorkspaceId && metaWorkspaceId !== workspaceId) {
    log.warn({ submissionId, wsParam: workspaceId, metaWorkspaceId }, "docuseal webhook: workspace mismatch");
    return NextResponse.json({ ok: true, skipped: "workspace mismatch" });
  }

  // A correctly signed delivery is the provider reaching us: record it as a
  // healthy connection before any local processing can fail.
  await recordIntegrationSuccess(workspaceId, "docuseal");

  const eventKey = webhookEventKey(event);
  const internalEvent = eventForDocusealWebhook(eventType, webhookSubmissionStatus(event));
  const envelopeStatus = internalEvent ? signatureEnvelopeStatusForEvent(internalEvent) : null;
  const decision =
    envelopeStatus === "completed"
      ? "accepted"
      : envelopeStatus === "declined"
        ? "declined"
        : null;

  // Event names are caller-controlled. For terminal events, require a fresh
  // provider read whose status agrees with the event before doing any local
  // state transition or document sync.
  if (decision) {
    const esignContext = await freshEsignContext(workspaceId);
    if (!esignContext) {
      log.error({ workspaceId, submissionId }, "docuseal webhook: live verification unavailable");
      return NextResponse.json({ error: "DocuSeal verification unavailable." }, { status: 503 });
    }
    try {
      const providerSubmission = await getSubmission(esignContext, submissionId);
      if (
        String(providerSubmission.id) !== submissionId ||
        !isVerifiedDocusealTerminalEvent(eventType, providerSubmission.status)
      ) {
        log.warn(
          { submissionId, eventType, providerStatus: providerSubmission.status },
          "docuseal webhook: terminal event failed live verification",
        );
        return NextResponse.json({ error: "DocuSeal event could not be verified." }, { status: 409 });
      }
    } catch (err) {
      log.error({ err, submissionId, eventType }, "docuseal webhook: live verification failed");
      return NextResponse.json({ error: "DocuSeal event could not be verified." }, { status: 502 });
    }
  }

  const signatureEnvelope = await ensureSignatureEnvelope({
    workspaceId,
    submissionId,
  });

  const [insertedEvent] = await db
    .insert(signatureEvents)
    .values({
      workspaceId,
      envelopeId: signatureEnvelope.id,
      eventKey,
      eventType,
      generatedAt: toDateOrNull(event.timestamp),
      payload: event,
    })
    .onConflictDoNothing()
    .returning({ id: signatureEvents.id, processedAt: signatureEvents.processedAt });
  let recorded = insertedEvent;
  if (!recorded) {
    const [existingEvent] = await db
      .select({ id: signatureEvents.id, processedAt: signatureEvents.processedAt })
      .from(signatureEvents)
      .where(and(eq(signatureEvents.workspaceId, workspaceId), eq(signatureEvents.eventKey, eventKey)))
      .limit(1);
    if (!existingEvent || existingEvent.processedAt) {
      return NextResponse.json({ ok: true, duplicate: true });
    }
    recorded = existingEvent;
  }

  const documentSignatureStatus =
    envelopeStatus === "completed"
      ? "signed"
      : envelopeStatus === "declined" || envelopeStatus === "voided"
        ? "declined"
        : envelopeStatus === "sent" || envelopeStatus === "delivered"
          ? "pending"
          : null;

  try {
    await applySignatureEnvelopeEvent({
      workspaceId,
      envelopeId: signatureEnvelope.id,
      event,
      eventKey,
      status: envelopeStatus,
    });

    // Voided in Harly: nothing here may touch its documents. The event woke the
    // reconciliation job, which closes the request or saves a signed copy.
    if (await voidedInHarly(workspaceId, signatureEnvelope.id)) {
      await markProcessed(recorded.id);
      return NextResponse.json({ ok: true, skipped: "voided in Harly" });
    }

    const offer = decision
      ? await resolveOffer(workspaceId, signatureEnvelope.id, submissionId)
      : null;
    const offerIsActionable = !offer || offer.status === "sent";

    // A late terminal event for a withdrawn/accepted/declined offer may still
    // update the local envelope event log, but must not download a signed PDF
    // or revive the offer.
    if (documentSignatureStatus && offerIsActionable) {
      await syncDocumentsForEnvelope({
        workspaceId,
        envelopeId: submissionId,
        signatureEnvelopeId: signatureEnvelope.id,
        signatureStatus: documentSignatureStatus,
        actorId: null,
      });
    }

    if (!decision) {
      await markProcessed(recorded.id);
      return NextResponse.json({ ok: true, skipped: eventType });
    }

    if (!offer) {
      log.warn({ submissionId, workspaceId }, "docuseal webhook: offer not found");
      await markProcessed(recorded.id);
      return NextResponse.json({ ok: true, skipped: "offer not found" });
    }
    if (offer.status === "sent") {
      log.info({ submissionId, offerId: offer.id, decision }, "docuseal webhook: applying decision");
      // Expiry is judged when the candidate signed, not when this delivery
      // happens to arrive. An outcome the offer cannot take is recorded and the
      // recruiter is told; the event is still marked processed so DocuSeal does
      // not retry it forever.
      const outcome = await applyOfferSignatureOutcome({
        workspaceId,
        offerId: offer.id,
        decision,
        source: "docuseal",
        signedAt:
          toDateOrNull(event.data?.completed_at ?? event.data?.declined_at ?? undefined) ??
          toDateOrNull(event.timestamp),
        declineReason: declineReasonOf(event),
      });
      if (!outcome.applied) {
        await db
          .update(signatureEvents)
          .set({ processedAt: new Date(), processingError: `Not applied: ${outcome.reason}` })
          .where(eq(signatureEvents.id, recorded.id));
        return NextResponse.json({ ok: true, skipped: outcome.reason });
      }
    } else {
      await markProcessed(recorded.id);
      return NextResponse.json({ ok: true, skipped: "offer no longer actionable" });
    }

    await markProcessed(recorded.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    await db
      .update(signatureEvents)
      .set({ processingError: err instanceof Error ? err.message : "Unknown processing error" })
      .where(eq(signatureEvents.id, recorded.id))
      .catch((updateError) => log.error(updateError, "docuseal webhook: event error update failed"));
    log.error({ err, submissionId, eventType }, "docuseal webhook processing failed");
    return NextResponse.json({ error: "Could not process DocuSeal event." }, { status: 500 });
  }
}

async function voidedInHarly(workspaceId: string, envelopeId: string) {
  const [envelope] = await db
    .select({ status: signatureEnvelopes.status, voidReason: signatureEnvelopes.voidReason })
    .from(signatureEnvelopes)
    .where(and(eq(signatureEnvelopes.workspaceId, workspaceId), eq(signatureEnvelopes.id, envelopeId)));
  return envelope?.status === "voided" && Boolean(envelope.voidReason);
}

/** The reason the signer gave for declining, from either event shape. */
function declineReasonOf(event: DocusealWebhookEvent): string | null {
  const reason =
    event.data?.decline_reason ??
    event.data?.submitters?.find((submitter) => submitter.decline_reason)?.decline_reason;
  return reason?.trim() || null;
}

function toDateOrNull(value: string | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function resolveOffer(
  workspaceId: string,
  signatureEnvelopeId: string,
  submissionId: string,
) {
  const cols = {
    id: offers.id,
    status: offers.status,
    candidateId: offers.candidateId,
    createdById: offers.createdById,
    title: offers.title,
  };
  let [offer] = await db
    .select(cols)
    .from(offers)
    .where(and(eq(offers.workspaceId, workspaceId), eq(offers.signatureEnvelopeRefId, signatureEnvelopeId)))
    .limit(1);
  if (!offer) {
    [offer] = await db
      .select(cols)
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.esignSubmissionId, submissionId)))
      .limit(1);
  }
  return offer;
}

async function ensureSignatureEnvelope(input: {
  workspaceId: string;
  submissionId: string;
}) {
  const [existing] = await db
    .select({ id: signatureEnvelopes.id })
    .from(signatureEnvelopes)
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.provider, "docuseal"),
        eq(signatureEnvelopes.providerEnvelopeId, input.submissionId),
      ),
    )
    .limit(1);
  if (existing) return existing;

  const [offer] = await db
    .select({ id: offers.id, title: offers.title, createdById: offers.createdById })
    .from(offers)
    .where(and(eq(offers.workspaceId, input.workspaceId), eq(offers.esignSubmissionId, input.submissionId)))
    .limit(1);

  const [created] = await db
    .insert(signatureEnvelopes)
    .values({
      workspaceId: input.workspaceId,
      provider: "docuseal",
      providerEnvelopeId: input.submissionId,
      kind: offer ? "offer" : "document",
      offerId: offer?.id ?? null,
      subject: offer?.title ?? null,
      createdById: offer?.createdById ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: signatureEnvelopes.id });
  if (created) {
    if (offer) {
      await db
        .update(offers)
        .set({ esignSubmissionId: input.submissionId, signatureEnvelopeRefId: created.id, updatedAt: new Date() })
        .where(and(eq(offers.workspaceId, input.workspaceId), eq(offers.id, offer.id)));
    }
    return created;
  }

  const [raced] = await db
    .select({ id: signatureEnvelopes.id })
    .from(signatureEnvelopes)
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.provider, "docuseal"),
        eq(signatureEnvelopes.providerEnvelopeId, input.submissionId),
      ),
    )
    .limit(1);
  if (!raced) throw new Error("Signature envelope could not be resolved.");
  return raced;
}

async function applySignatureEnvelopeEvent(input: {
  workspaceId: string;
  envelopeId: string;
  event: DocusealWebhookEvent;
  eventKey: string;
  status: SignatureEnvelopeStatus | null;
}) {
  const eventDate = toDateOrNull(input.event.timestamp) ?? new Date();
  const data = input.event.data;

  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: signatureEnvelopes.status })
      .from(signatureEnvelopes)
      .where(and(eq(signatureEnvelopes.id, input.envelopeId), eq(signatureEnvelopes.workspaceId, input.workspaceId)))
      .for("update")
      .limit(1);
    if (!current) throw new Error("Signature envelope disappeared during processing.");

    const values: Partial<typeof signatureEnvelopes.$inferInsert> = {
      lastEventAt: eventDate,
      lastEventKey: input.eventKey,
      nextReconcileAt: new Date(),
      reconcileError: null,
      updatedAt: new Date(),
    };
    if (input.status && canAdvanceSignatureEnvelope(current.status, input.status)) {
      values.status = input.status;
      if (input.status === "sent") values.sentAt = eventDate;
      if (input.status === "delivered") values.deliveredAt = eventDate;
      if (input.status === "completed") values.completedAt = toDateOrNull(data?.completed_at ?? undefined) ?? eventDate;
      if (input.status === "declined") values.declinedAt = toDateOrNull(data?.declined_at ?? undefined) ?? eventDate;
      if (input.status === "voided") values.voidedAt = eventDate;
    }
    await tx
      .update(signatureEnvelopes)
      .set(values)
      .where(and(eq(signatureEnvelopes.id, input.envelopeId), eq(signatureEnvelopes.workspaceId, input.workspaceId)));

    // Reflect signer progress on the recipient row. Form events carry a single
    // submitter (data.email + data.status); submission events carry submitters[].
    // Match by email within this envelope — the stable business key we control.
    const signers = data?.submitters?.length
      ? data.submitters
      : data?.email
        ? [{ email: data.email, status: data.status, completed_at: data.completed_at, declined_at: data.declined_at }]
        : [];
    for (const signer of signers) {
      if (!signer.email) continue;
      const status = signer.status?.trim().toLowerCase() ?? "unknown";
      await tx
        .update(signatureRecipients)
        .set({
          status,
          signedAt: status === "completed" ? toDateOrNull(signer.completed_at ?? undefined) ?? eventDate : undefined,
          declinedAt: status === "declined" ? toDateOrNull(signer.declined_at ?? undefined) ?? eventDate : undefined,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(signatureRecipients.workspaceId, input.workspaceId),
            eq(signatureRecipients.envelopeId, input.envelopeId),
            eq(signatureRecipients.email, signer.email.trim().toLowerCase()),
          ),
        );
    }
  });
}

async function markProcessed(eventId: string) {
  await db
    .update(signatureEvents)
    .set({ processedAt: new Date(), processingError: null })
    .where(eq(signatureEvents.id, eventId));
}
