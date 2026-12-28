import type { OfferRequestItem } from "@/features/candidate-requests/staff";
/** Client-safe offer types and labels. */

export type OfferStatus =
  | "draft"
  | "sent"
  | "accepted"
  | "declined"
  | "expired"
  | "withdrawn";

export const OFFER_STATUS_META: Record<
  OfferStatus,
  { variant: "neutral" | "info" | "success" | "danger" }
> = {
  draft: { variant: "neutral" },
  sent: { variant: "info" },
  accepted: { variant: "success" },
  declined: { variant: "danger" },
  expired: { variant: "neutral" },
  withdrawn: { variant: "neutral" },
};

/**
 * Statuses of an offer that is still being worked on. At most one open offer
 * exists per application (enforced by a partial unique index) and every path
 * that closes an application has to close the open offer with it.
 */
export const OPEN_OFFER_STATUSES = [
  "draft",
  "sent",
] as const satisfies readonly OfferStatus[];

export function isOpenOfferStatus(status: string): boolean {
  return (OPEN_OFFER_STATUSES as readonly string[]).includes(status);
}

/** Where a decision on an offer came from (stored on `offers.decision_source`). */
export const OFFER_DECISION_SOURCES = [
  "dashboard",
  "api",
  "portal",
  "docuseal",
  "native_signature",
  "reconciliation",
  "expiry",
] as const;
export type OfferDecisionSource = (typeof OFFER_DECISION_SOURCES)[number];

/** Categories a candidate (or a recruiter recording the answer) can give for declining. */
export const OFFER_DECLINE_REASON_CODES = [
  "compensation",
  "other_offer",
  "role_or_scope",
  "location_or_remote",
  "timing",
  "personal",
  "other",
] as const;
export type OfferDeclineReasonCode = (typeof OFFER_DECLINE_REASON_CODES)[number];

export function isOfferDeclineReasonCode(
  value: unknown,
): value is OfferDeclineReasonCode {
  return (
    typeof value === "string" &&
    (OFFER_DECLINE_REASON_CODES as readonly string[]).includes(value)
  );
}

export type OfferApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled";

/**
 * Derived from the offer's approval rounds, never stored on the offer: the
 * offer stays a draft while its approval is pending. `approved` only while the
 * terms are the ones that were approved.
 */
export type OfferApprovalState = "pending" | "approved" | "rejected";

export type OfferApprovalItem = {
  id: string;
  status: OfferApprovalStatus;
  requestedByName: string | null;
  requestedByImage?: string | null;
  requestNote: string | null;
  decidedByName: string | null;
  decidedByImage?: string | null;
  decisionComment: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type CandidateOfferItem = {
  /** What the candidate asked about it; only for viewers with `offers:manage`. */
  requests?: OfferRequestItem[];
  id: string;
  applicationId: string;
  jobTitle: string;
  status: OfferStatus;
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: string | null;
  expiresAt: string | null;
  notes: string | null;
  createdByName: string | null;
  createdByImage?: string | null;
  decidedAt: string | null;
  createdAt: string;
  sentAt: string | null;
  declineReasonCode: OfferDeclineReasonCode | null;
  declineReason: string | null;
  /** The earlier offer this one replaces, when the offer was re-issued. */
  supersedesOfferId: string | null;
  /** Workspace document template the letter is rendered from (null: built-in). */
  letterTemplateId: string | null;
  /** The workspace requires approval before an offer can be sent. */
  requiresApproval: boolean;
  /** Where the approval of the CURRENT terms stands (null: never asked). */
  approvalStatus: OfferApprovalState | null;
  /** The current terms were approved (or approval is not required). */
  readyToSend: boolean;
  /** The viewer may approve or reject a pending request on this offer. */
  viewerCanApprove: boolean;
  /** Latest approval round, newest first. */
  approvals: OfferApprovalItem[];
};

export function formatOfferComp(
  offer: {
    salaryAmount: number | null;
    currency: string | null;
    salaryPeriod: "annual" | "monthly" | null;
  },
  locale = "en-US",
  periodLabels: { annual: string; monthly: string } = {
    annual: "/year",
    monthly: "/month",
  },
): string | null {
  if (offer.salaryAmount == null) return null;
  let amount: string;
  try {
    amount = offer.currency
      ? new Intl.NumberFormat(locale, {
          style: "currency",
          currency: offer.currency,
          maximumFractionDigits: 0,
        }).format(offer.salaryAmount)
      : new Intl.NumberFormat(locale).format(offer.salaryAmount);
  } catch {
    amount = `${offer.currency ?? ""} ${new Intl.NumberFormat(locale).format(offer.salaryAmount)}`.trim();
  }
  const period =
    offer.salaryPeriod === "monthly"
      ? periodLabels.monthly
      : offer.salaryPeriod === "annual"
        ? periodLabels.annual
        : "";
  return `${amount}${period}`;
}
