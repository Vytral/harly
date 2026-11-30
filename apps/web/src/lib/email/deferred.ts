import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { db, emailOutbox } from "@harly/db";

/**
 * Deferred candidate email. A rejection can be held back so the recruiter has
 * time to change their mind: it is queued with `sendAt`, stays `pending` and
 * visible in the delivery log, and is cancelled by either the recruiter or any
 * later change of the application.
 *
 * Producers pass `sendAt` in the enqueue options (see `EnqueueOptions` in outbox-processor);
 * the helpers here pick the delay and cancel what is still waiting.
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

/** Kinds that announce the state of an application and so go stale when it changes. */
export const APPLICATION_STATE_EMAIL_KINDS = ["pipeline.stage", "pipeline.rejected"] as const;

/**
 * Cancel the candidate emails of one application that no worker has sent yet.
 * Call it when the application's status changes away from what those emails
 * announce (a rejection undone, a hire reversed). Rows already `processing`
 * are caught by the revalidation at delivery. Returns how many were cancelled.
 */
export async function cancelPendingApplicationEmails(
  input: {
    workspaceId: string;
    applicationId: string;
    kinds?: readonly string[];
    note?: string;
  },
  database: typeof db = db,
): Promise<number> {
  const cancelled = await database
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: input.note ?? "Cancelled: the application changed before this email was sent.",
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(
      and(
        eq(emailOutbox.workspaceId, input.workspaceId),
        eq(emailOutbox.status, "pending"),
        inArray(emailOutbox.kind, [...(input.kinds ?? APPLICATION_STATE_EMAIL_KINDS)]),
        sql`${emailOutbox.payload}->>'applicationId' = ${input.applicationId}`,
        isNull(emailOutbox.providerMessageId),
        isNull(emailOutbox.sentAt),
      ),
    )
    .returning({ id: emailOutbox.id });
  return cancelled.length;
}
