import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";

import {
  applicationStageHistory,
  candidates,
  db,
  effectiveStageKind,
  jobStages,
  workspaceSettings,
} from "@harly/db";

import { candidateVisibleStageId, type PortalStage } from "./application-progress";
import { stepEnteredAt, type StageStay } from "./expectations";
import type { CandidateVisible } from "./rejection-visibility";

export type ExpectationApplication = {
  id: string;
  status: string;
  jobId: string;
  currentStageId: string | null;
  appliedAt: Date;
  jobStatus: string;
};

/** `shown`: an offer reached the candidate. `pending`: it is waiting for their answer. */
export type ExpectationOffer = { shown: boolean; pending: boolean };

export type CandidateExpectation = {
  /** The company's words about what happens next. */
  nextStep: string | null;
  /** Both null when no response time is configured or its start is unknown. */
  days: number | null;
  enteredAt: Date | null;
  /** The candidate's stored zone, until their browser says otherwise. */
  timeZone: string | null;
};

/**
 * What each application's candidate is told to expect. Nothing for an
 * application that is closed, waiting on the candidate, on a job that no
 * longer takes applications, in a workspace that hides application status or
 * where the company configured nothing. Takes masked rows only; a caller acting
 * for one candidate names them to get their time zone.
 */
export async function loadCandidateExpectations<T extends ExpectationApplication>(
  { workspaceId, candidateId }: { workspaceId: string; candidateId?: string },
  rows: readonly CandidateVisible<T>[],
  offerOf: (row: T) => ExpectationOffer,
): Promise<Map<string, CandidateExpectation>> {
  const result = new Map<string, CandidateExpectation>();
  const open = rows.filter((row) => row.status === "active" && row.jobStatus === "open" && !offerOf(row).pending);
  if (open.length === 0) return result;

  const [settings] = await db
    .select({
      showStatus: workspaceSettings.portalShowApplicationStatus,
      days: workspaceSettings.candidateResponseDays,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (settings?.showStatus === false) return result;
  const workspaceDays = settings?.days ?? null;

  const stageRows = await db
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspaceId),
        inArray(jobStages.jobId, [...new Set(open.map((row) => row.jobId))]),
      ),
    )
    .orderBy(asc(jobStages.order));
  const configured = stageRows.some((stage) => stage.candidateNextStep || stage.candidateResponseDays !== null);
  if (workspaceDays === null && !configured) return result;

  const historyRows = await db
    .select({
      applicationId: applicationStageHistory.applicationId,
      toStageId: applicationStageHistory.toStageId,
      createdAt: applicationStageHistory.createdAt,
    })
    .from(applicationStageHistory)
    .where(
      and(
        eq(applicationStageHistory.workspaceId, workspaceId),
        inArray(applicationStageHistory.applicationId, open.map((row) => row.id)),
      ),
    )
    .orderBy(asc(applicationStageHistory.createdAt), asc(applicationStageHistory.id));
  const history = new Map<string, StageStay[]>();
  for (const { applicationId, toStageId, createdAt } of historyRows) {
    if (!toStageId) continue;
    history.set(applicationId, [...(history.get(applicationId) ?? []), { toStageId, createdAt }]);
  }

  const [candidate] = candidateId
    ? await db
        .select({ timeZone: candidates.timezone })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, candidateId)))
        .limit(1)
    : [];

  const outcome = new Set(
    stageRows
      .filter((stage) => ["rejected", "withdrawn"].includes(effectiveStageKind(stage)))
      .map((stage) => stage.id),
  );

  for (const row of open) {
    const jobStageRows = stageRows.filter((stage) => stage.jobId === row.jobId);
    const steps: PortalStage[] = jobStageRows
      .filter((stage) => !stage.archivedAt && !outcome.has(stage.id))
      .map((stage) => ({ id: stage.id, order: stage.order, kind: effectiveStageKind(stage) }));
    const visibleFor = (stageId: string | null) =>
      candidateVisibleStageId({ stages: steps, currentStageId: stageId, status: "active", offerShown: offerOf(row).shown });
    const visibleStageId = visibleFor(row.currentStageId);
    const stage = jobStageRows.find((entry) => entry.id === visibleStageId);
    // A stage the candidate's path does not list says nothing.
    if (visibleStageId && !steps.some((step) => step.id === visibleStageId)) continue;

    const days = stage?.candidateResponseDays ?? workspaceDays;
    const nextStep = stage?.candidateNextStep?.trim() || null;
    let enteredAt: Date | null = null;
    if (days !== null) {
      enteredAt = visibleStageId
        ? stepEnteredAt({
            history: history.get(row.id) ?? [],
            visibleStageId,
            shownAs: (id) => (outcome.has(id) ? null : steps.some((step) => step.id === id) ? visibleFor(id) : id),
          })
        : row.appliedAt;
      // Nobody records entering the first stage in imported or older data.
      if (!enteredAt && visibleStageId === steps[0]?.id && !history.has(row.id)) enteredAt = row.appliedAt;
    }
    if (!nextStep && !enteredAt) continue;
    result.set(row.id, {
      nextStep,
      days: enteredAt ? days : null,
      enteredAt,
      timeZone: candidate?.timeZone ?? null,
    });
  }
  return result;
}
