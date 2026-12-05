/**
 * The delays a rejection email can be held back by, so a recruiter has time to
 * change their mind. Pure, so the rejection dialog (a client component) and the
 * server share one list. The server turns a delay into the outbox `sendAt`.
 */

/** Delays, in hours, the rejection flow offers. `0` sends at once. */
export const REJECTION_EMAIL_DELAY_HOURS = [0, 1, 4, 24, 72] as const;
export type RejectionEmailDelayHours = (typeof REJECTION_EMAIL_DELAY_HOURS)[number];

export function isRejectionEmailDelay(value: unknown): value is RejectionEmailDelayHours {
  return (REJECTION_EMAIL_DELAY_HOURS as readonly unknown[]).includes(value);
}

/** The `sendAt` for a delay in hours, or undefined to send immediately. */
export function rejectionEmailSendAt(
  delayHours: number | null | undefined,
  now: Date = new Date(),
): Date | undefined {
  if (!delayHours || delayHours <= 0) return undefined;
  return new Date(now.getTime() + delayHours * 60 * 60 * 1000);
}
