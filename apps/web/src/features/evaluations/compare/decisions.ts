import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, db, evaluationRubrics, hiringDecisions } from "@harly/db";

import { resolveRejectionReason } from "@/features/rejection-reasons/data";
import { requireApplicationPermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import { loadComparison } from "./data";
import {
  DECISION_OUTCOMES,
  MAX_RATIONALE_LENGTH,
  type DecisionOutcome,
  type SnapshotRow,
} from "./shared";

export type DecisionInput = {
  /** Chosen by the caller, so a repeated send records one decision. */
  id: string;
  jobId: string;
  /** Who was on screen. */
  comparedIds: string[];
  applicationId: string;
  outcome: DecisionOutcome;
  rationale: string;
  /** Required for `do_not_proceed`, ignored otherwise. */
  rejectionReasonCode?: string | null;
  /** `digest` of this person as the decider saw them. */
  digest: string;
};

export type DecisionResult =
  | { ok: true; id: string }
  | { ok: false; reason: "invalid" | "rationale_required" | "reason_required" | "hidden" | "changed" | "not_found" };

/**
 * Writes down what a person decided and what they were looking at. Append only:
 * a correction is another entry. It moves, rejects and emails nobody.
 */
export async function recordDecision(input: DecisionInput): Promise<DecisionResult> {
  const context = await requireApplicationPermission("candidates:move", input.applicationId);
  if (input.outcome === "do_not_proceed") {
    await requireApplicationPermission("candidates:reject", input.applicationId);
  }
  const workspaceId = context.organization.id;
  const userId = context.user.id;
  if (!DECISION_OUTCOMES.includes(input.outcome)) return { ok: false, reason: "invalid" };
  const rationale = input.rationale.trim();
  if (!rationale) return { ok: false, reason: "rationale_required" };
  if (rationale.length > MAX_RATIONALE_LENGTH) return { ok: false, reason: "invalid" };

  const comparison = await loadComparison(input.jobId, input.comparedIds);
  const person = comparison.people.find((entry) => entry.applicationId === input.applicationId);
  if (!person) return { ok: false, reason: "not_found" };
  // Nobody decides on what blind feedback still keeps from them.
  if (person.hidden) return { ok: false, reason: "hidden" };
  if (person.digest !== input.digest) return { ok: false, reason: "changed" };

  let reasonCode: string | null = null;
  if (input.outcome === "do_not_proceed") {
    const reason = input.rejectionReasonCode
      ? await resolveRejectionReason(workspaceId, input.rejectionReasonCode)
      : null;
    if (!reason) return { ok: false, reason: "reason_required" };
    reasonCode = reason.code;
  }

  // This person's column only: another's data in this row would outlive their erasure.
  const rows: SnapshotRow[] = comparison.criteria.flatMap((criterion) => {
    const cell = criterion.cells[person.applicationId];
    return cell ? [{ label: criterion.label, private: criterion.private, cell }] : [];
  });
  const [rubric] = person.version === null
    ? []
    : await db
        .select({ id: evaluationRubrics.id })
        .from(evaluationRubrics)
        .where(
          and(
            eq(evaluationRubrics.workspaceId, workspaceId),
            eq(evaluationRubrics.jobId, input.jobId),
            eq(evaluationRubrics.version, person.version),
          ),
        )
        .limit(1);

  const event = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(hiringDecisions)
      .values({
        id: input.id,
        workspaceId,
        applicationId: person.applicationId,
        outcome: input.outcome,
        rationale,
        rejectionReasonCode: reasonCode,
        rubricId: rubric?.id ?? null,
        snapshot: {
          version: person.version,
          facts: person.facts,
          overall: person.overall,
          rows,
          comparedWith: comparison.people.map((entry) => entry.applicationId).filter((id) => id !== person.applicationId),
        },
        decidedById: userId,
      })
      .onConflictDoNothing()
      .returning({ id: hiringDecisions.id });
    if (!created) return null;
    const [application] = await tx
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, person.applicationId)));
    return persistDomainEvent(tx, {
      name: "hiring_decision.recorded",
      workspaceId,
      actorId: userId,
      aggregateType: "application",
      aggregateId: person.applicationId,
      payload: {
        application: { id: person.applicationId },
        candidate: { id: application!.candidateId },
        job: { id: input.jobId },
        decisionId: created.id,
        outcome: input.outcome,
      },
    });
  });

  if (!event) {
    // The same send again, or an id that belongs to somebody else's row.
    const [mine] = await db
      .select({ id: hiringDecisions.id })
      .from(hiringDecisions)
      .where(
        and(
          eq(hiringDecisions.id, input.id),
          eq(hiringDecisions.workspaceId, workspaceId),
          eq(hiringDecisions.applicationId, person.applicationId),
          eq(hiringDecisions.decidedById, userId),
        ),
      );
    return mine ? { ok: true, id: mine.id } : { ok: false, reason: "invalid" };
  }
  await publishPersistedDomainEvents([event]);
  await logAuditEvent({
    workspaceId,
    actorId: userId,
    actorEmail: context.user.email,
    action: "hiring_decision.recorded",
    resourceType: "application",
    resourceId: person.applicationId,
    metadata: { outcome: input.outcome },
  });
  return { ok: true, id: input.id };
}
