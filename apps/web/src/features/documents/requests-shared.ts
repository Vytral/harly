/**
 * Client-safe shared types + status metadata for document requests. Imported by
 * both the recruiter dashboard and the candidate portal, so it must stay free of
 * server-only imports.
 */

/** Labels live in `labels.documents.requestStatus.<status>`. */
export const DOCUMENT_REQUEST_STATUS_META = {
  pending: { className: "bg-status-quiet text-status-quiet-ink" },
  submitted: { className: "bg-warning-clay/10 text-warning-clay" },
  accepted: { className: "bg-sage-wash text-success-olive" },
  declined: { className: "bg-danger-rust/10 text-danger-rust" },
  waived: { className: "bg-status-quiet text-status-quiet-ink" },
  cancelled: { className: "bg-status-quiet text-status-quiet-ink" },
} as const;

export type DocumentRequestStatus = keyof typeof DOCUMENT_REQUEST_STATUS_META;

export type DocumentSignatureStatus = "unsigned" | "pending" | "signed" | "declined" | "expired";

/**
 * Allowed status moves. A request only ever moves along these edges:
 * pending -> submitted -> accepted | declined, a declined request is
 * re-submitted by the candidate, and a recruiter can waive any request that is
 * not yet resolved or cancel one the candidate has not touched. Accepted,
 * waived and cancelled are terminal: nothing overwrites them.
 */
const TRANSITIONS: Record<DocumentRequestStatus, readonly DocumentRequestStatus[]> = {
  pending: ["submitted", "waived", "cancelled"],
  submitted: ["accepted", "declined", "waived"],
  declined: ["submitted", "waived"],
  accepted: [],
  waived: [],
  cancelled: [],
};

export function isDocumentRequestStatus(status: string): status is DocumentRequestStatus {
  return Object.hasOwn(TRANSITIONS, status);
}

export function canTransitionRequest(from: string, to: DocumentRequestStatus): boolean {
  return isDocumentRequestStatus(from) && TRANSITIONS[from].includes(to);
}

/** Statuses a request may be in when it moves to `to`, for guarded UPDATEs. */
export function requestStatusesBefore(to: DocumentRequestStatus): DocumentRequestStatus[] {
  return (Object.keys(TRANSITIONS) as DocumentRequestStatus[]).filter((from) =>
    TRANSITIONS[from].includes(to),
  );
}

/** Terminal states can't be re-uploaded or re-reviewed. */
export function isTerminalRequestStatus(status: string): boolean {
  return isDocumentRequestStatus(status) && TRANSITIONS[status].length === 0;
}

/** The candidate may (re)upload only while pending or after a decline. */
export function canCandidateUpload(status: string): boolean {
  return status === "pending" || status === "declined";
}

/** A reviewer may act only on a submitted request. */
export function canReviewRequest(status: string): boolean {
  return status === "submitted";
}

/** A recruiter may waive a request that is not yet accepted, waived or cancelled. */
export function canWaiveRequest(status: string): boolean {
  return canTransitionRequest(status, "waived");
}

/** Only a request the candidate has not acted on can be cancelled. */
export function canCancelRequest(status: string): boolean {
  return canTransitionRequest(status, "cancelled");
}

/** Cancelled requests stay for history but are invisible to the candidate. */
export function isCandidateVisibleRequestStatus(status: string): boolean {
  return status !== "cancelled";
}

/** Hours before `dueAt` that a still-pending request starts reminding. */
export const REQUEST_REMINDER_LEAD_HOURS = 48;
/** Days past `dueAt` after which the candidate is no longer reminded. */
export const REQUEST_REMINDER_OVERDUE_DAYS = 7;
/** Minimum gap between two reminders for the same request. */
export const REQUEST_REMINDER_INTERVAL_HOURS = 24;

export type RequestReminderKind = "due_soon" | "overdue";

const HOUR_MS = 3_600_000;

/**
 * Which reminder, if any, a request is due for. Only requests still waiting on
 * the candidate (pending) with a due date remind: due within the lead window or
 * overdue for at most a week, at most once per interval.
 */
export function selectRequestReminder(
  request: { status: string; dueAt: Date | null; lastReminderAt: Date | null },
  now: Date,
): RequestReminderKind | null {
  if (request.status !== "pending" || !request.dueAt) return null;
  const untilDue = request.dueAt.getTime() - now.getTime();
  if (untilDue > REQUEST_REMINDER_LEAD_HOURS * HOUR_MS) return null;
  if (-untilDue > REQUEST_REMINDER_OVERDUE_DAYS * 24 * HOUR_MS) return null;
  if (
    request.lastReminderAt &&
    now.getTime() - request.lastReminderAt.getTime() < REQUEST_REMINDER_INTERVAL_HOURS * HOUR_MS
  ) {
    return null;
  }
  return request.dueAt.getTime() <= now.getTime() ? "overdue" : "due_soon";
}

export type DocumentRequestItem = {
  id: string;
  applicationId: string;
  candidateId: string;
  packageId: string | null;
  title: string;
  instructions: string | null;
  status: DocumentRequestStatus;
  dueAt: string | null;
  documentId: string | null;
  documentName: string | null;
  signatureStatus: DocumentSignatureStatus | null;
  signatureProvider: string | null;
  requestedByName: string | null;
  submittedAt: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
};

/** A request as the candidate sees it in the portal. */
export type PortalDocumentRequestItem = DocumentRequestItem & {
  /** The document has an open signature request and it is the candidate's turn. */
  awaitingCandidateSignature: boolean;
  signatureExpiresAt: string | null;
};
