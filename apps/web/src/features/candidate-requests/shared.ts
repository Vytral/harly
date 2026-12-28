/**
 * What a candidate can ask about an offer besides signing or declining, shared
 * by the portal, the team's panel and the API. Client-safe.
 */

export const OFFER_REQUEST_KINDS = ["deadline_extension", "offer_counter", "offer_accept_intent"] as const;
export type OfferRequestKind = (typeof OFFER_REQUEST_KINDS)[number];

export const OFFER_REQUEST_STATUSES = ["open", "approved", "declined", "closed"] as const;
export type OfferRequestStatus = (typeof OFFER_REQUEST_STATUSES)[number];

/** `offer_counter` is the candidate's question about the offer, terms included. */
export const OFFER_REQUEST_NOTE_MAX_LENGTH = 1000;
export const OFFER_REQUEST_NAME_MAX_LENGTH = 200;
export const OFFER_REQUEST_ANSWER_MAX_LENGTH = 2000;

/** The furthest a candidate can ask to move the date, and how long after it lapsed. */
export const EXTENSION_MAX_DAYS = 30;

/** Offer statuses whose open requests still wait for an answer. */
export const ANSWERABLE_OFFER_STATUSES = ["sent", "expired"] as const;

const DAY_MS = 86_400_000;

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The days (`yyyy-mm-dd`, in the workspace time zone) a candidate may propose as
 * the new respond-by date, or null when they cannot ask.
 */
export function extensionBounds(input: {
  now: Date;
  expiresAt: Date | null;
  /** `yyyy-mm-dd` of today and of the current deadline, in the workspace time zone. */
  today: string;
  deadlineDay: string | null;
  startDay: string | null;
}): { min: string; max: string } | null {
  const { now, expiresAt, today, deadlineDay, startDay } = input;
  if (!expiresAt || !deadlineDay) return null;
  if (now.getTime() - expiresAt.getTime() > EXTENSION_MAX_DAYS * DAY_MS) return null;
  const lapsed = expiresAt <= now;
  const later = addDays(deadlineDay, 1);
  const min = lapsed || later < today ? today : later;
  let max = addDays(deadlineDay > today ? deadlineDay : today, EXTENSION_MAX_DAYS);
  // A respond-by date after the first day of work is refused when granted.
  if (startDay && startDay < max) max = startDay;
  return min <= max ? { min, max } : null;
}
