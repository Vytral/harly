import type { Offer } from "@harly/db";

/** Public API / event shape of an offer. Keep DB-only fields out. */
export function serializeOffer(offer: Offer) {
  return {
    id: offer.id,
    applicationId: offer.applicationId,
    candidateId: offer.candidateId,
    jobId: offer.jobId,
    status: offer.status,
    title: offer.title,
    salaryAmount: offer.salaryAmount,
    currency: offer.currency,
    salaryPeriod: offer.salaryPeriod,
    equity: offer.equity,
    startDate: offer.startDate?.toISOString() ?? null,
    expiresAt: offer.expiresAt?.toISOString() ?? null,
    notes: offer.notes,
    createdById: offer.createdById,
    sentAt: offer.sentAt?.toISOString() ?? null,
    decidedAt: offer.decidedAt?.toISOString() ?? null,
    declineReasonCode: offer.declineReasonCode,
    declineReason: offer.declineReason,
    supersedesOfferId: offer.supersedesOfferId,
    letterTemplateId: offer.letterTemplateId,
    approvedAt: offer.approvedAt?.toISOString() ?? null,
    createdAt: offer.createdAt.toISOString(),
    updatedAt: offer.updatedAt.toISOString(),
  };
}
