/** Safe for the client. */
export const WITHDRAW_REASONS = [
  "accepted_other_offer",
  "not_right_role",
  "salary",
  "location",
  "timing",
  "personal",
  "other",
] as const;
export type WithdrawReason = (typeof WITHDRAW_REASONS)[number];
export const WITHDRAW_NOTE_MAX_LENGTH = 500;
