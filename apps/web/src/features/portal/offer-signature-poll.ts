import type { OfferSignatureState } from "@/lib/esign/offer-signature-state";

/** About a minute in total, then the candidate checks by hand. */
export const SIGNATURE_CHECK_DELAYS_MS = [1_000, 3_000, 5_000, 10_000, 15_000, 30_000];

export type SignatureCheck = OfferSignatureState | "resolved";

/**
 * Ask until the offer is settled or the delays run out. "unsigned" is only
 * believed once every try is used up: the provider can lag the redirect.
 * Returns null when the caller stopped waiting.
 */
export async function pollOfferSignature(input: {
  check: () => Promise<SignatureCheck>;
  wait: (ms: number) => Promise<void>;
  stopped: () => boolean;
}): Promise<"resolved" | "unsigned" | "stalled" | null> {
  let last: SignatureCheck = "unknown";
  for (const delay of SIGNATURE_CHECK_DELAYS_MS) {
    await input.wait(delay);
    if (input.stopped()) return null;
    last = await input.check().catch(() => "unknown" as const);
    if (input.stopped()) return null;
    if (last === "resolved") return "resolved";
  }
  return last === "unsigned" ? "unsigned" : "stalled";
}
