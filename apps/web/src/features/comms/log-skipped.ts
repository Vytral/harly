import "server-only";

import { db, emailOutbox } from "@harly/db";

import { rejectionHold } from "./rejection-hold";

/**
 * Keeps the answer to "why did this person not get it" for people a bulk email
 * left out. The row is born cancelled and holds no content, so nothing can ever
 * send it, and merge and erasure treat it like any other queued email.
 */
export async function recordSkippedBulkEmail(input: {
  workspaceId: string;
  actorId: string;
  batchId: string;
  skipped: { suppressed: string[]; consentEnded: string[]; missingValue: string[] };
}) {
  const left = await Promise.all([
    ...input.skipped.consentEnded.map(async (candidateId) => ({ candidateId, reason: "consent_ended" })),
    ...input.skipped.missingValue.map(async (candidateId) => ({ candidateId, reason: "missing_value" })),
    ...input.skipped.suppressed.map(async (candidateId) => ({
      candidateId,
      // The composer leaves out people with a held rejection under the same count.
      reason: (await rejectionHold({ candidateId, workspaceId: input.workspaceId }))
        ? "rejection_pending"
        : "suppressed",
    })),
  ]);
  if (left.length === 0) return;
  await db
    .insert(emailOutbox)
    .values(
      left.map(({ candidateId, reason }) => ({
        workspaceId: input.workspaceId,
        kind: "candidate.bulk",
        payload: { candidateId, skipped: reason },
        status: "cancelled",
        lastError: "Not sent: left out of a bulk email.",
        dedupeKey: `bulk-skipped:${input.batchId}:${candidateId}`,
        actorId: input.actorId,
        candidateId,
      })),
    )
    .onConflictDoNothing();
}
