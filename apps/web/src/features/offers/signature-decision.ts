import "server-only";

import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";
import { OfferDecisionError } from "./decision";
import { decideOfferNow, getOfferRecord, OfferLifecycleError } from "./lifecycle";
import { notifyOfferFollowers } from "./notify";
import type { OfferDecisionSource } from "./shared";

const log = createLogger("offer-signature-decision");

export type SignatureOutcomeResult =
  | { applied: true }
  /** The signature is valid but the offer can no longer take it; the recruiter was told. */
  | { applied: false; reason: string };

/** Why a finished signature could not become a decision (stable, English, for logs). */
function refusalReason(error: OfferDecisionError | OfferLifecycleError): string {
  if (error instanceof OfferDecisionError) {
    return {
      offerChanged: "offer_not_waiting",
      offerExpired: "offer_expired_before_signing",
      offerSigned: "offer_not_waiting",
      applicationNotFound: "application_missing",
      applicationNotActive: "application_not_active",
      applicationChanged: "application_changed",
    }[error.code];
  }
  return error.code === "notSent" ? "offer_not_waiting" : error.code;
}

/**
 * Apply the outcome of the candidate's signature (completed or declined) to
 * the offer. Shared by the DocuSeal webhook and the reconciliation cron.
 *
 * A signature that arrives for an offer that cannot take it (expired before
 * the candidate signed, the application was rejected or hired elsewhere, the
 * offer was withdrawn) is not an error to retry forever: it is recorded, the
 * recruiter is told so they can follow up with the candidate, and the caller
 * marks the event as processed. Anything else (a database failure) is thrown
 * so the caller can retry with backoff.
 */
export async function applyOfferSignatureOutcome(input: {
  workspaceId: string;
  offerId: string;
  decision: "accepted" | "declined";
  source: Extract<OfferDecisionSource, "docuseal" | "reconciliation">;
  /** When the candidate signed; expiry is judged at this moment. */
  signedAt: Date | null;
  declineReason?: string | null;
}): Promise<SignatureOutcomeResult> {
  try {
    await decideOfferNow({
      workspaceId: input.workspaceId,
      actorUserId: null,
      offerId: input.offerId,
      decision: input.decision,
      source: input.source,
      decidedAt: input.signedAt ?? undefined,
      declineReasonCode: input.decision === "declined" ? "other" : null,
      declineReason: input.declineReason ?? null,
    });
    return { applied: true };
  } catch (error) {
    if (!(error instanceof OfferDecisionError || error instanceof OfferLifecycleError)) {
      throw error;
    }
    // The webhook, the cron and the portal can all deliver one signature: the
    // losers of that race have nothing to report.
    const offer = await getOfferRecord(input.workspaceId, input.offerId);
    if (offer?.status === input.decision) return { applied: true };
    const reason = refusalReason(error);
    log.warn({ offerId: input.offerId, decision: input.decision, reason }, "signature outcome could not be applied");
    await notifyNotApplied(input.workspaceId, input.offerId, input.decision, reason);
    return { applied: false, reason };
  }
}

async function notifyNotApplied(
  workspaceId: string,
  offerId: string,
  decision: "accepted" | "declined",
  reason: string,
) {
  try {
    const offer = await getOfferRecord(workspaceId, offerId);
    if (!offer) return;
    const t = await getTranslations("server.offers.actions");
    await notifyOfferFollowers({
      workspaceId,
      offer,
      type: "offer.signature_not_applied",
      title: t("signatureNotApplied.title", { title: offer.title }),
      body: t(`signatureNotApplied.reasons.${reason}`, { decision: t(`decisions.${decision}`) }),
      copy: { key: "offerSignatureNotApplied", values: { offerTitle: offer.title, reason } },
      dedupeKey: `offer:${offer.id}:signature-not-applied:${decision}`,
    });
  } catch (error) {
    log.error({ error, offerId }, "could not notify about an unapplied signature");
  }
}
