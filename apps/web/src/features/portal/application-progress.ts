/**
 * What a candidate sees about where their application stands: the step they
 * are on, how far along that is, and a plain-language line about what it
 * means. Pure, so the dashboard, the list and the detail page say the same
 * thing and it can be unit tested without a database.
 */

import type { StageKind } from "@harly/db/stage-kind";

import { phaseKind } from "@/features/applications/next-steps";

export type PortalApplicationStatus = "active" | "hired" | "rejected" | "withdrawn";

export type PortalStage = {
  id: string;
  name: string;
  order: number;
  /** Stored meaning of the stage, for the step gates; never shown. */
  kind?: StageKind;
};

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
  if (!ordered.every((stage) => stage.kind)) return input.currentStageId;
  const typed = ordered.map((stage) => ({ id: stage.id, order: stage.order, kind: stage.kind! }));
  const phaseOf = (stageId: string) => phaseKind({ stages: typed, currentStageId: stageId });
  if (phaseOf(input.currentStageId) !== "offer") return input.currentStageId;
  const firstOfferIndex = ordered.findIndex((stage) => phaseOf(stage.id) === "offer");
  return firstOfferIndex > 0 ? ordered[firstOfferIndex - 1]!.id : null;
}

export type PortalProgressTone = "info" | "success" | "danger" | "neutral";

export type PortalApplicationProgress = {
  /** 1-based step of the current stage, or null when unknown or hidden. */
  step: number | null;
  total: number;
  currentStageName: string | null;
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

export function portalApplicationProgress(
  input: {
    stages: PortalStage[];
    currentStageId: string | null;
    status: PortalApplicationStatus;
    /** Workspace setting: when false, stage names stay private. */
    showStages: boolean;
    orgName?: string;
  },
  t: PortalProgressTranslator,
): PortalApplicationProgress {
  const stages = input.showStages ? input.stages : [];
  const index = stages.findIndex((stage) => stage.id === input.currentStageId);
  const total = stages.length;
  const step = index >= 0 ? index + 1 : null;
  const currentStageName = index >= 0 ? stages[index]!.name : null;
  const org = input.orgName?.trim() || t("orgFallback");

  switch (input.status) {
    case "hired":
      return {
        step: total > 0 ? total : null,
        total,
        currentStageName,
        tone: "success",
        label: t("hiredLabel"),
        headline: t("hiredHeadline"),
        body: t("hiredBody", { org }),
      };
    case "rejected":
      return {
        step,
        total,
        currentStageName,
        tone: "danger",
        label: t("rejectedLabel"),
        headline: t("rejectedHeadline"),
        body: t("rejectedBody", { org }),
      };
    case "withdrawn":
      return {
        step,
        total,
        currentStageName,
        tone: "neutral",
        label: t("withdrawnLabel"),
        headline: t("withdrawnHeadline"),
        body: t("withdrawnBody"),
      };
    default:
      break;
  }

  if (!currentStageName || step === null) {
    return {
      step: null,
      total,
      currentStageName: null,
      tone: "info",
      label: t("reviewLabel"),
      headline: t("reviewLabel"),
      body: t("reviewBody", { org }),
    };
  }

  return {
    step,
    total,
    currentStageName,
    tone: "info",
    label: t("inProgressLabel"),
    headline: currentStageName,
    body:
      step === 1
        ? t("firstStepBody", { org })
        : t("laterStepBody", { step, total, org }),
  };
}
