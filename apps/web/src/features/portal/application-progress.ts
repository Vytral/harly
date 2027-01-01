/**
 * What a candidate sees about where their application stands: the step they
 * are on, how far along that is, and a plain-language line about what it
 * means. Pure, so the dashboard, the list and the detail page say the same
 * thing and it can be unit tested without a database.
 */

import type { StageKind } from "@harly/db/stage-kind";

import { phaseKind, type PhaseKind } from "@/features/applications/next-steps";

export type PortalApplicationStatus = "active" | "hired" | "rejected" | "withdrawn";

/**
 * A pipeline stage as the portal receives it: its stored meaning and the
 * public name a recruiter chose, never the internal working name.
 */
export type PortalStage = {
  id: string;
  order: number;
  /** Stored meaning of the stage (`effectiveStageKind`). */
  kind: StageKind;
  /** Name chosen for candidates, if any (`job_stages.public_name`). */
  publicName?: string | null;
};

/**
 * One step on the candidate's path. Consecutive stages that read the same to a
 * candidate (two interview rounds without public names) are one step.
 */
export type PortalStep = {
  id: string;
  stageIds: string[];
  label: string;
  phase: PhaseKind;
};

const PHASE_LABEL_KEYS: Record<PhaseKind, string> = {
  applied: "stepApplied",
  screening: "stepScreening",
  interview: "stepInterview",
  offer: "stepOffer",
  hired: "stepHired",
  rejected: "rejectedLabel",
  withdrawn: "withdrawnLabel",
};

/**
 * The steps a candidate sees for a job, from stored stage kinds. A stage shows
 * its public name when the recruiter set one, otherwise the label of its
 * meaning ("Interviewing"); a custom stage without a public name belongs to
 * the step before it. Internal stage names are never used.
 */
export function candidateSteps(
  stages: readonly PortalStage[],
  t: PortalProgressTranslator,
): PortalStep[] {
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  const steps: PortalStep[] = [];
  let phase: PhaseKind = "applied";
  for (const stage of ordered) {
    if (stage.kind !== "custom") phase = stage.kind;
    const publicName = stage.publicName?.trim();
    const label = publicName || t(PHASE_LABEL_KEYS[phase]);
    const previous = steps[steps.length - 1];
    if (previous && previous.label === label) {
      previous.stageIds.push(stage.id);
      continue;
    }
    steps.push({ id: stage.id, stageIds: [stage.id], label, phase });
  }
  return steps;
}

/**
 * The stage a candidate sees as current. An application at the offer step
 * (an Offer-kind stage, or a custom stage after one) shows the step before it
 * until an offer has actually reached the candidate (sent, or already
 * answered or expired): a draft or an offer waiting for approval is internal.
 */
export function candidateVisibleStageId(input: {
  stages: readonly PortalStage[];
  currentStageId: string | null;
  status: PortalApplicationStatus;
  /** The candidate has received an offer for this application. */
  offerShown: boolean;
}): string | null {
  if (input.status !== "active" || input.offerShown || !input.currentStageId) {
    return input.currentStageId;
  }
  const ordered = [...input.stages].sort((a, b) => a.order - b.order);
  const phaseOf = (stageId: string) => phaseKind({ stages: ordered, currentStageId: stageId });
  if (phaseOf(input.currentStageId) !== "offer") return input.currentStageId;
  const firstOfferIndex = ordered.findIndex((stage) => phaseOf(stage.id) === "offer");
  return firstOfferIndex > 0 ? ordered[firstOfferIndex - 1]!.id : null;
}

export type PortalProgressTone = "info" | "success" | "danger" | "neutral";

export type PortalApplicationProgress = {
  /** The candidate's path; empty when the workspace hides application status. */
  steps: PortalStep[];
  /** 0-based index of the current step in `steps`, or -1 when unknown or hidden. */
  currentIndex: number;
  /** Label of the current step, or null when unknown or hidden. */
  currentStepLabel: string | null;
  tone: PortalProgressTone;
  /** Short status label for pills ("In review", "Hired"). */
  label: string;
  headline: string;
  body: string;
};

/**
 * `t` resolves keys under `labels.portal.applicationProgress`, so the same
 * helper works from server and client callers.
 */
export type PortalProgressTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;

const PHASE_BODY_KEYS: Partial<Record<PhaseKind, string>> = {
  applied: "appliedBody",
  screening: "screeningBody",
  interview: "interviewBody",
  offer: "offerBody",
};

/**
 * Where an application stands for the candidate. Pass the stage the candidate
 * may see (`candidateVisibleStageId`) as `currentStageId`.
 */
export function portalApplicationProgress(
  input: {
    stages: readonly PortalStage[];
    currentStageId: string | null;
    status: PortalApplicationStatus;
    /** Workspace setting: when false, the steps stay private. */
    showStages: boolean;
    /** The job no longer takes applications. */
    jobClosed?: boolean;
    orgName?: string;
  },
  t: PortalProgressTranslator,
): PortalApplicationProgress {
  const steps = input.showStages ? candidateSteps(input.stages, t) : [];
  const stepIndex = steps.findIndex(
    (step) => input.currentStageId !== null && step.stageIds.includes(input.currentStageId),
  );
  const org = input.orgName?.trim() || t("orgFallback");
  const base = { steps };

  switch (input.status) {
    case "hired":
      return {
        ...base,
        currentIndex: steps.length - 1,
        currentStepLabel: steps[steps.length - 1]?.label ?? null,
        tone: "success",
        label: t("hiredLabel"),
        headline: t("hiredHeadline"),
        body: t("hiredBody", { org }),
      };
    case "rejected":
      return {
        ...base,
        currentIndex: stepIndex,
        currentStepLabel: steps[stepIndex]?.label ?? null,
        tone: "danger",
        label: t("rejectedLabel"),
        headline: t("rejectedHeadline"),
        body: t("rejectedBody", { org }),
      };
    case "withdrawn":
      return {
        ...base,
        currentIndex: stepIndex,
        currentStepLabel: steps[stepIndex]?.label ?? null,
        tone: "neutral",
        label: t("withdrawnLabel"),
        headline: t("withdrawnHeadline"),
        body: t("withdrawnBody"),
      };
    default:
      break;
  }

  const current = steps[stepIndex];
  // An open application on a closed job: say so, and promise nothing. An offer
  // on the table keeps its own words.
  const closedBody =
    input.jobClosed && input.showStages && current?.phase !== "offer" ? t("closedJobBody", { org }) : null;
  if (!current) {
    return {
      ...base,
      currentIndex: -1,
      currentStepLabel: null,
      tone: "info",
      label: t("reviewLabel"),
      headline: t("reviewLabel"),
      body: closedBody ?? t("reviewBody", { org }),
    };
  }

  const bodyKey = PHASE_BODY_KEYS[current.phase] ?? "laterStepBody";
  return {
    ...base,
    currentIndex: stepIndex,
    currentStepLabel: current.label,
    tone: "info",
    label: t("inProgressLabel"),
    headline: current.label,
    body: closedBody ?? t(bodyKey, { org }),
  };
}
