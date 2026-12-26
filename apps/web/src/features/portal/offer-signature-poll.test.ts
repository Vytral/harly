import { describe, expect, it, vi } from "vitest";

import {
  pollOfferSignature,
  SIGNATURE_CHECK_DELAYS_MS,
  type SignatureCheck,
} from "./offer-signature-poll";

const run = (answers: (attempt: number) => Promise<SignatureCheck>) => {
  let attempt = 0;
  const check = vi.fn(() => answers(attempt++));
  return pollOfferSignature({ check, wait: async () => undefined, stopped: () => false }).then(
    (outcome) => ({ outcome, calls: check.mock.calls.length }),
  );
};

describe("waiting for a DocuSeal signature", () => {
  it("stops as soon as the offer is settled", async () => {
    expect(await run(async (n) => (n === 1 ? "resolved" : "signed"))).toEqual({ outcome: "resolved", calls: 2 });
  });

  it("gives up after a fixed number of tries, failures included", async () => {
    const result = await run(async (n) => {
      if (n === 0) throw new Error("network");
      return "signed";
    });
    expect(result).toEqual({ outcome: "stalled", calls: SIGNATURE_CHECK_DELAYS_MS.length });
  });

  it("believes 'not signed' only once every try is used", async () => {
    expect(await run(async () => "unsigned")).toEqual({ outcome: "unsigned", calls: SIGNATURE_CHECK_DELAYS_MS.length });
  });

  it("stops asking when the card goes away", async () => {
    const check = vi.fn(async () => "signed" as const);
    expect(await pollOfferSignature({ check, wait: async () => undefined, stopped: () => true })).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });
});
