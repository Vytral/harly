import { eq, lte } from "drizzle-orm";

import { db, rateLimitBuckets } from "@harly/db";

/** How long a delivery fingerprint is remembered for replay detection. */
const CAL_DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Clock/processing skew tolerated before an event counts as older than state. */
const CAL_STALE_SKEW_MS = 60_000;

export function calDeliveryKey(workspaceId: string, uid: string, triggerEvent: string, createdAt: string) {
  return `cal-delivery:${workspaceId}:${uid}:${triggerEvent}:${createdAt}`;
}

/**
 * Claim a (uid, triggerEvent, createdAt) delivery. Returns false when the same
 * delivery was already accepted within the TTL, i.e. a replay. Backed by the
 * rate-limit bucket table, so it is shared across instances without a schema
 * change.
 */
export async function claimCalDelivery(key: string): Promise<boolean> {
  const now = new Date();
  const [row] = await db
    .insert(rateLimitBuckets)
    .values({ key, count: 1, resetAt: new Date(now.getTime() + CAL_DELIVERY_TTL_MS) })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: 1,
        resetAt: new Date(now.getTime() + CAL_DELIVERY_TTL_MS),
        updatedAt: now,
      },
      // Only an expired fingerprint may be reclaimed.
      setWhere: lte(rateLimitBuckets.resetAt, now),
    })
    .returning({ key: rateLimitBuckets.key });
  return Boolean(row);
}

/** Forget a claim so a provider retry can be processed after a failure. */
export async function releaseCalDelivery(key: string) {
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
}

/**
 * True when the delivery predates what we already know about the interview: it
 * was generated before the interview row existed, or clearly before its last
 * update. A replayed old BOOKING_RESCHEDULED must not roll the time back.
 */
export function isStaleCalEvent(
  eventAt: Date | null,
  interview: { createdAt: Date; updatedAt: Date },
): boolean {
  if (!eventAt) return false;
  const t = eventAt.getTime();
  return (
    t + CAL_STALE_SKEW_MS < interview.createdAt.getTime() ||
    t + CAL_STALE_SKEW_MS < interview.updatedAt.getTime()
  );
}
