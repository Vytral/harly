/**
 * Client-safe part of the offers inbox (`./inbox` runs on the server only):
 * the views, the row type and the row helpers the inbox table uses.
 */

import type { OfferApprovalState, OfferStatus } from "./shared";

/**
 * The offers inbox: every offer the caller may see, across jobs. "Awaiting
 * approval" is not an offer status (the offer stays a draft while a request is
 * pending), so the inbox filters on it as its own view.
 */
export const OFFER_INBOX_STATUSES = [
  "draft",
  "awaiting_approval",
  "sent",
  "accepted",
  "declined",
  "expired",
  "withdrawn",
] as const;
export type OfferInboxStatus = (typeof OFFER_INBOX_STATUSES)[number];

export function parseOfferInboxStatus(value: string | undefined): OfferInboxStatus | undefined {
  return (OFFER_INBOX_STATUSES as readonly string[]).includes(value ?? "")
    ? (value as OfferInboxStatus)
    : undefined;
}

/** Open offers whose respond-by date falls within this many days count as expiring soon. */
export const EXPIRING_SOON_DAYS = 7;
export const OFFER_INBOX_PAGE_SIZE = 25;

export type OfferInboxFilters = {
  status?: OfferInboxStatus;
  expiringSoon?: boolean;
  jobId?: string;
  ownerId?: string;
  /** Only offers still being worked on (draft or sent). */
  openOnly?: boolean;
  page?: number;
  pageSize?: number;
};

export type OfferInboxItem = {
  id: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  candidateAvatarUrl: string | null;
  candidateAvatarFallbackSrcs: string[];
  jobId: string;
  jobTitle: string;
  title: string;
  status: OfferStatus;
  approvalStatus: OfferApprovalState | null;
  requiresApproval: boolean;
  viewerCanApprove: boolean;
  expiresAt: string | null;
  /** Still open although its respond-by date has passed (the expiry job has not run yet). */
  pastDeadline: boolean;
  sentAt: string | null;
  createdAt: string;
  ownerId: string;
  ownerName: string | null;
  ownerImage: string | null;
  /** Terms summary for the inbox table. */
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  hasEquity: boolean;
  startDate: string | null;
  /** The latest approval round on this offer, if any was asked for. */
  approvalRound: {
    status: string;
    requestedByName: string | null;
    decidedByName: string | null;
    requestedAt: string;
    decidedAt: string | null;
  } | null;
};

/** The candidate's profile on the offer's application, Offers tab open. */
export function offerCandidateHref(item: Pick<OfferInboxItem, "candidateId" | "applicationId">): string {
  return `/dashboard/candidates/${item.candidateId}?application=${item.applicationId}&tab=offers`;
}

/**
 * The line under the candidate's name. The offer title defaults to the job
 * title, so it is only shown when it says something else.
 */
export function offerSubtitle(item: Pick<OfferInboxItem, "title" | "jobTitle">, showJob: boolean): string {
  const title = item.title.trim();
  const distinct = title !== "" && title !== item.jobTitle.trim();
  if (!showJob) return distinct ? title : "";
  return distinct ? `${item.jobTitle} · ${title}` : item.jobTitle;
}
