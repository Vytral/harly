/** Pure scheduling rules for offer deadlines and reminders (no database). */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long before the respond-by date the recruiter is warned. */
export const OFFER_EXPIRY_WARNING_MS = 48 * HOUR_MS;

/** The candidate reminder policy of a workspace (shared with signature links). */
export type OfferReminderPolicy = { cadenceDays: number; maxReminders: number };

/**
 * Whether a candidate reminder is due. The first one is measured from the send
 * time, the next ones from the previous reminder. A policy cadence of 0 turns
 * reminders off, and none go out once the deadline has passed.
 */
export function isCandidateReminderDue(input: {
  now: Date;
  sentAt: Date | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  expiresAt: Date | null;
  policy: OfferReminderPolicy;
}): boolean {
  const { now, policy } = input;
  if (policy.cadenceDays <= 0 || input.reminderCount >= policy.maxReminders) return false;
  if (input.expiresAt && input.expiresAt.getTime() <= now.getTime()) return false;
  const since = input.lastReminderAt ?? input.sentAt;
  if (!since) return false;
  return since.getTime() + policy.cadenceDays * DAY_MS <= now.getTime();
}
