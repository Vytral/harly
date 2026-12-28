/**
 * What `document_associations.target_type` may hold. Adding one is a decision
 * about whose the document is: retention, permanent deletion, legal holds and
 * role scope read these lists (see `document-targets.guard.test.ts` in the app).
 */

/** The native offer letter currently out for an offer. */
export const OFFER_LETTER_TARGET_TYPE = "offer_letter";
/** A letter that was replaced by a newer one; kept so history is not lost. */
export const SUPERSEDED_OFFER_LETTER_TARGET_TYPE = "offer_letter_superseded";

/** Every type whose target is an offer, so the document is its candidate's. */
export const OFFER_DOCUMENT_TARGET_TYPES = [
  "offer",
  OFFER_LETTER_TARGET_TYPE,
  SUPERSEDED_OFFER_LETTER_TARGET_TYPE,
] as const;

/** Those that still say what the offer says: a replaced letter does not. */
export const CURRENT_OFFER_DOCUMENT_TARGET_TYPES = ["offer", OFFER_LETTER_TARGET_TYPE] as const;

export const DOCUMENT_TARGET_TYPES = [
  "workspace",
  "job",
  "candidate",
  "application",
  ...OFFER_DOCUMENT_TARGET_TYPES,
] as const;

export type DocumentTargetType = (typeof DOCUMENT_TARGET_TYPES)[number];
