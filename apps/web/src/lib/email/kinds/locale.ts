import type { LocaleRecipient } from "./define";

export function byCandidateEmail(
  payload: Record<string, unknown>,
): LocaleRecipient {
  return typeof payload.candidateEmail === "string"
    ? { email: payload.candidateEmail }
    : null;
}

export function byOffer(payload: Record<string, unknown>): LocaleRecipient {
  return typeof payload.offerId === "string" && payload.offerId
    ? { offerId: payload.offerId }
    : byCandidateEmail(payload);
}
