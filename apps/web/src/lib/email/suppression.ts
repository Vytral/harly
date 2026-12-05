import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { db, emailSuppressions, type EmailSuppression } from "@harly/db";

export type SuppressionReason = EmailSuppression["reason"];

/**
 * `transactional`: mail about the candidate's own application (stage updates,
 * interviews, offers, replies). `bulk`: mass or automated mail.
 */
export type SuppressionScope = "transactional" | "bulk";

/** Outbox kinds that are bulk or automated and therefore honor an unsubscribe. */
export const BULK_OUTBOX_KINDS: ReadonlySet<string> = new Set([
  "candidate.bulk",
  "automation.email",
]);

/**
 * Outbox kinds addressed to a candidate (or an external contact) and so subject
 * to the suppression list. Staff mail (reports, recruiter notices) and signing
 * codes are never suppressed. Offers and offer reminders resolve their
 * recipient at delivery and check there.
 */
export const SUPPRESSIBLE_OUTBOX_KINDS: ReadonlySet<string> = new Set([
  "pipeline.stage",
  "pipeline.rejected",
  "interview.scheduled",
  "interview.rescheduled",
  "interview.canceled",
  "interview.reminder",
  "offer.withdrawn",
  "application.received.candidate",
  "automation.email",
  "candidate.bulk",
  "privacy.request.received",
]);

export function suppressionScopeForKind(kind: string): SuppressionScope {
  return BULK_OUTBOX_KINDS.has(kind) ? "bulk" : "transactional";
}

/** Which reasons stop a send of this scope. A bounce or complaint stops everything. */
function blockingReasons(scope: SuppressionScope): SuppressionReason[] {
  return scope === "bulk"
    ? ["bounce", "complaint", "unsubscribe", "manual"]
    : ["bounce", "complaint", "manual"];
}

export function normalizeSuppressedEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The suppression entry that blocks this send, or null when the address may be emailed. */
export async function findBlockingSuppression(
  workspaceId: string,
  emails: string[],
  scope: SuppressionScope,
  database: typeof db = db,
): Promise<Pick<EmailSuppression, "email" | "reason" | "detail"> | null> {
  const normalized = [...new Set(emails.map(normalizeSuppressedEmail).filter(Boolean))];
  if (normalized.length === 0) return null;
  const [row] = await database
    .select({
      email: emailSuppressions.email,
      reason: emailSuppressions.reason,
      detail: emailSuppressions.detail,
    })
    .from(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.workspaceId, workspaceId),
        inArray(emailSuppressions.email, normalized),
        inArray(emailSuppressions.reason, blockingReasons(scope)),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Idempotent: an address already on the list keeps its reason unless a bounce or complaint replaces a softer one. */
export async function addSuppression(
  input: {
    workspaceId: string;
    email: string;
    reason: SuppressionReason;
    detail?: string | null;
    outboxId?: string | null;
    createdById?: string | null;
  },
  database: typeof db = db,
): Promise<void> {
  const insert = database.insert(emailSuppressions).values({
    workspaceId: input.workspaceId,
    email: normalizeSuppressedEmail(input.email),
    reason: input.reason,
    detail: input.detail?.slice(0, 500) ?? null,
    outboxId: input.outboxId ?? null,
    createdById: input.createdById ?? null,
  });
  if (input.reason === "bounce" || input.reason === "complaint") {
    // A bounce or complaint outranks an unsubscribe: it blocks all mail.
    await insert.onConflictDoUpdate({
      target: [emailSuppressions.workspaceId, emailSuppressions.email],
      set: {
        reason: input.reason,
        detail: input.detail?.slice(0, 500) ?? null,
        outboxId: input.outboxId ?? null,
      },
      setWhere: sql`${emailSuppressions.reason} in ('unsubscribe', 'manual')`,
    });
    return;
  }
  await insert.onConflictDoNothing({
    target: [emailSuppressions.workspaceId, emailSuppressions.email],
  });
}

export async function removeSuppression(
  workspaceId: string,
  email: string,
  database: typeof db = db,
): Promise<boolean> {
  const removed = await database
    .delete(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.workspaceId, workspaceId),
        eq(emailSuppressions.email, normalizeSuppressedEmail(email)),
      ),
    )
    .returning({ id: emailSuppressions.id });
  return removed.length > 0;
}

/** Human copy for a skipped send, stored on the outbox row. */
export function suppressionNote(reason: SuppressionReason): string {
  switch (reason) {
    case "bounce":
      return "Not sent: this address bounced earlier, so the workspace stopped emailing it.";
    case "complaint":
      return "Not sent: this recipient marked an earlier email as spam, so the workspace stopped emailing it.";
    case "unsubscribe":
      return "Not sent: this recipient unsubscribed from bulk and automated email.";
    case "manual":
      return "Not sent: this address is on the workspace suppression list.";
  }
}
