/** Stored as the run's `error`, and translated by the run timeline. */
export const REJECTION_HOLD_CODES = {
  waiting: "WAITING_FOR_REJECTION_NOTICE",
  cancelled: "REJECTION_EMAIL_CANCELLED",
  withdrawn: "REJECTION_WITHDRAWN",
  candidateWithdrew: "CANDIDATE_WITHDREW",
} as const;
