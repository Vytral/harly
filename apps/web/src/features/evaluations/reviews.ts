import "server-only";

import { and, eq, sql } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  db,
  evaluationReviews,
  evaluationRubrics,
} from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import {
  evaluationLock,
  loadVerdictRows,
  refreshReviewedScore,
  REVIEWABLE_RUBRIC_STATUSES,
} from "@/features/evaluations/score-facts";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requireApplicationPermission } from "@/features/workspaces/permissions-server";
import { latestReviews } from "@/lib/evaluation/review-model";
import { readVerdictStatus, type VerdictStatus } from "@/lib/evaluation/projection";
import { logAuditEvent } from "@/lib/audit-log";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";
import { emitWebhookEvent, webhookOptionsAfterPersist } from "@/server/webhooks/emit";

export const MAX_REVIEW_NOTE_LENGTH = 2000;

export type ReviewInput = {
  applicationId: string;
  criterionKey: string;
  action: "confirm" | "override";
  /** Override only. */
  toStatus?: VerdictStatus;
  note?: string | null;
  /** The latest review of this criterion the reviewer saw; null for none. */
  expectedReviewId: string | null;
  /** The evaluation run the reviewer saw. */
  expectedOutputHash: string | null;
};

export type ReviewResult =
  | { ok: true; reviewId: string }
  | {
      ok: false;
      reason: "conflict" | "hidden" | "not_reviewable" | "not_found" | "note_required" | "no_change";
    };

/**
 * Confirm or override one verdict. It records an opinion: it never moves,
 * rejects or emails anyone.
 */
export async function submitReview(input: ReviewInput): Promise<ReviewResult> {
  const context = await requireApplicationPermission("collab:write", input.applicationId);
  const workspaceId = context.organization.id;
  const userId = context.user.id;
  const actor = await resolveSearchActor();
  const hidden = await hiddenScoreApplicationIds(
    { workspaceId, userId, permissions: actor.permissions },
    [input.applicationId],
  );
  if (hidden.has(input.applicationId)) return { ok: false, reason: "hidden" };

  const note = input.note?.trim().slice(0, MAX_REVIEW_NOTE_LENGTH) || null;
  if (input.action === "override" && !note) return { ok: false, reason: "note_required" };

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(evaluationLock(workspaceId, input.applicationId));
    const [evaluation] = await tx
      .select({
        id: aiEvaluations.id,
        candidateId: aiEvaluations.candidateId,
        jobId: applications.jobId,
        rubricId: aiEvaluations.rubricId,
        rubricStatus: evaluationRubrics.status,
        outputHash: aiEvaluations.outputHash,
      })
      .from(aiEvaluations)
      .innerJoin(applications, eq(applications.id, aiEvaluations.applicationId))
      .leftJoin(evaluationRubrics, eq(evaluationRubrics.id, aiEvaluations.rubricId))
      .where(
        and(
          eq(aiEvaluations.workspaceId, workspaceId),
          eq(aiEvaluations.applicationId, input.applicationId),
        ),
      )
      .limit(1);
    if (!evaluation) return { ok: false, reason: "not_found" } as const;
    if (!REVIEWABLE_RUBRIC_STATUSES.includes(evaluation.rubricStatus ?? "")) {
      return { ok: false, reason: "not_reviewable" } as const;
    }
    // Nobody rules on criteria they are not allowed to read.
    const [shared] = await shareableEvaluationText([evaluation], actor);
    if (shared !== evaluation) return { ok: false, reason: "not_reviewable" } as const;
    const machine = (await loadVerdictRows([evaluation.id], tx)).find(
      (row) => row.key === input.criterionKey,
    );
    if (!machine) return { ok: false, reason: "not_found" } as const;

    const previous = latestReviews(
      await tx
        .select()
        .from(evaluationReviews)
        .where(
          and(
            eq(evaluationReviews.workspaceId, workspaceId),
            eq(evaluationReviews.applicationId, input.applicationId),
            eq(evaluationReviews.criterionKey, input.criterionKey),
          ),
        ),
    ).get(input.criterionKey);
    const current = previous?.toStatus ?? readVerdictStatus(machine.status);
    const toStatus = input.action === "override" ? input.toStatus : current;

    // A repeated submit (double click, retried request) is already stored.
    if (
      previous &&
      previous.reviewerId === userId &&
      previous.action === input.action &&
      (input.action === "confirm" || previous.toStatus === toStatus) &&
      previous.note === note &&
      previous.rubricId === evaluation.rubricId &&
      input.expectedReviewId !== previous.id
    ) {
      return { ok: true, reviewId: previous.id, event: null } as const;
    }
    if ((previous?.id ?? null) !== input.expectedReviewId || evaluation.outputHash !== input.expectedOutputHash) {
      return { ok: false, reason: "conflict" } as const;
    }
    if (!toStatus || (input.action === "override" && toStatus === current)) {
      return { ok: false, reason: "no_change" } as const;
    }

    const [review] = await tx
      .insert(evaluationReviews)
      .values({
        workspaceId,
        applicationId: input.applicationId,
        evaluationId: evaluation.id,
        criterionKey: input.criterionKey,
        action: input.action,
        fromStatus: current,
        toStatus,
        note,
        reviewerId: userId,
        rubricId: evaluation.rubricId,
        // Under the lock, so reviews are ordered as they were applied.
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: evaluationReviews.id });
    await refreshReviewedScore(tx, evaluation.id);
    const event = await persistDomainEvent(tx, {
      name: "evaluation.reviewed",
      workspaceId,
      actorId: userId,
      aggregateType: "application",
      aggregateId: input.applicationId,
      payload: {
        application: { id: input.applicationId },
        candidate: { id: evaluation.candidateId },
        job: { id: evaluation.jobId },
        evaluation: { id: evaluation.id },
        ...(/^[a-z0-9_.-]{1,80}$/i.test(input.criterionKey) ? { criterionKey: input.criterionKey } : {}),
        action: input.action,
      },
    });
    return { ok: true, reviewId: review!.id, event } as const;
  });

  if (!outcome.ok) return outcome;
  if (outcome.event) {
    await publishPersistedDomainEvents([outcome.event]);
    await emitWebhookEvent(
      workspaceId,
      "evaluation.reviewed",
      outcome.event.payload,
      webhookOptionsAfterPersist(outcome.event),
    );
    await logAuditEvent({
      workspaceId,
      actorId: userId,
      actorEmail: context.user.email,
      action: "evaluation.reviewed",
      resourceType: "application",
      resourceId: input.applicationId,
      metadata: { criterionKey: input.criterionKey, review: input.action },
    });
  }
  return { ok: true, reviewId: outcome.reviewId };
}
