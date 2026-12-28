import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { candidateRequests, type db } from "@harly/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What happened to the offers whose open requests no longer wait. */
export type OfferChange = "accepted" | "declined" | "withdrawn" | "extended";

/**
 * Settle the open requests of offers that changed, inside the transaction that
 * changed them: the offer row is locked, so a request is never answered for an
 * offer that already moved on. Expiry settles nothing: a candidate who asked for
 * more time is still waiting.
 */
export async function settleOfferRequests(
  tx: Tx,
  input: {
    workspaceId: string;
    offerIds: readonly string[];
    change: OfferChange;
    /** The member who caused it; null for the candidate, a signature or a job. */
    actorUserId: string | null;
  },
): Promise<void> {
  if (input.offerIds.length === 0) return;
  const open = and(
    eq(candidateRequests.workspaceId, input.workspaceId),
    inArray(candidateRequests.offerId, [...input.offerIds]),
    eq(candidateRequests.status, "open"),
  );
  const now = new Date();
  const settle = { decidedById: input.actorUserId, decidedAt: now, updatedAt: now };
  // A member recording the change answered the request; anything else only closes it.
  const answered =
    input.change === "extended"
      ? "deadline_extension"
      : input.change === "accepted" && input.actorUserId
        ? "offer_accept_intent"
        : null;
  if (answered) {
    await tx
      .update(candidateRequests)
      .set({ status: "approved", ...settle })
      .where(and(open, eq(candidateRequests.kind, answered)));
  }
  if (input.change !== "extended") {
    await tx.update(candidateRequests).set({ status: "closed", ...settle }).where(open);
  }
}
