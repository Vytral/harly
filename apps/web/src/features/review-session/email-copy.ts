/** What a rejection will do to the candidate, in words. Pure. */
export type RejectionNotice =
  | "held"
  | "now"
  | "offerNow"
  | "portalOnly"
  | "nothing"
  | "noAddressPortal"
  | "noAddressNothing";

export function rejectionNotice(input: {
  sendEmail: boolean;
  hasEmail: boolean;
  holdMinutes: number;
  portalShowsStatus: boolean;
  hasSentOffer: boolean;
}): RejectionNotice {
  if (!input.hasEmail) return input.portalShowsStatus ? "noAddressPortal" : "noAddressNothing";
  if (!input.sendEmail) return input.portalShowsStatus ? "portalOnly" : "nothing";
  if (input.hasSentOffer) return "offerNow";
  return input.holdMinutes > 0 ? "held" : "now";
}

/** Whole hours when it divides, minutes otherwise. */
export function holdDuration(minutes: number): { unit: "minutes" | "hours"; count: number } {
  return minutes >= 60 && minutes % 60 === 0
    ? { unit: "hours", count: minutes / 60 }
    : { unit: "minutes", count: minutes };
}
