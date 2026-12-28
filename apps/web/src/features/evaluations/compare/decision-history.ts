import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { applications, candidates, db, hiringDecisions, scorecards, user } from "@harly/db";

import { redactText } from "@/features/candidates/anonymize";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import { scorecardVisibilitySql } from "@/features/scorecards/visibility";
import type { ActorAccess } from "@/features/workspaces/actor-access";
import { getWorkspaceAiStatus } from "@/lib/ai/config";

/**
 * The decisions people recorded about one application, newest first, for a
 * caller outside the comparison screen. A reason is an opinion: it is withheld
 * and redacted as that screen does it. What the decider was looking at stays in
 * Harly. The caller has checked that the actor may see the application.
 */
export async function listHiringDecisions(actor: ActorAccess, applicationId: string) {
  const workspaceId = actor.workspaceId;
  const [person] = await db
    .select({
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      phone: candidates.phone,
    })
    .from(applications)
    .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), eq(candidates.workspaceId, workspaceId)))
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .limit(1);
  if (!person) throw ApiError.notFound("Application not found.");

  const viewer = { workspaceId, userId: actor.userId, permissions: actor.permissions };
  const [rows, reasons, hidden, visible, ai, own] = await Promise.all([
    db
      .select({ decision: hiringDecisions, by: user.name })
      .from(hiringDecisions)
      .leftJoin(user, eq(user.id, hiringDecisions.decidedById))
      .where(and(eq(hiringDecisions.workspaceId, workspaceId), eq(hiringDecisions.applicationId, applicationId)))
      .orderBy(desc(hiringDecisions.createdAt), desc(hiringDecisions.id))
      .limit(100),
    rejectionReasonLabels(workspaceId),
    hiddenScoreApplicationIds(viewer, [applicationId]),
    scorecardVisibilitySql(viewer),
    getWorkspaceAiStatus(workspaceId),
    db
      .select({ id: scorecards.id })
      .from(scorecards)
      .where(
        and(
          eq(scorecards.workspaceId, workspaceId),
          eq(scorecards.applicationId, applicationId),
          eq(scorecards.authorId, actor.userId),
        ),
      )
      .limit(1),
  ]);
  const withheld = hidden.has(applicationId) || (visible !== undefined && own.length === 0);

  return rows.map(({ decision, by }) => ({
    id: decision.id,
    applicationId,
    outcome: decision.outcome,
    rationale:
      withheld || decision.rationale === null
        ? null
        : ai.resumeAnonymization
          ? redactText(decision.rationale, person)
          : decision.rationale,
    /** True when blind feedback keeps the reason from this caller. */
    rationaleHidden: withheld,
    reason: decision.rejectionReasonCode
      ? (reasons.get(decision.rejectionReasonCode) ?? decision.rejectionReasonCode)
      : null,
    decidedBy: by,
    decidedAt: decision.createdAt.toISOString(),
  }));
}
