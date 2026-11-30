import { applicationStatusForStageKind } from "@harly/db/stage-kind";

import { OPEN_OFFER_STATUSES, type OfferStatus } from "@/features/offers/shared";
import type { JobStageOption } from "@/features/pipeline/stage-options";

/**
 * What the decision bar offers as THE next step for the application in focus.
 * It follows the stage kind and the application's offers, never a stage name,
 * and never proposes a silent hire or rejection: those always go through a
 * confirmation (or the rejection dialog).
 */
export type PrimaryAction =
  /** Nothing left to decide (hired). */
  | { kind: "none" }
  /** A rejected or withdrawn application can be reopened. */
  | { kind: "reactivate" }
  /** Offer stage, no live offer yet: draft one. */
  | { kind: "createOffer" }
  /** Offer stage with an offer in progress: go and handle it. */
  | { kind: "reviewOffer" }
  /** The offer was accepted: hiring is the remaining step. */
  | { kind: "hire" }
  /** Move on; `stage` is the next open stage, or null when only the menu applies. */
  | { kind: "advance"; stage: JobStageOption | null };

export type PrimaryActionInput = {
  status: "active" | "hired" | "rejected" | "withdrawn";
  stageKind: JobStageOption["kind"] | null;
  offers: ReadonlyArray<{ status: OfferStatus }>;
  canManageOffers: boolean;
  /** Active stages of the job in pipeline order. */
  stages: readonly JobStageOption[];
  currentStageId: string | null;
};

/** The next stage after the current one that is still part of the open pipeline. */
export function nextOpenStage(
  stages: readonly JobStageOption[],
  currentStageId: string | null,
): JobStageOption | null {
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  const index = ordered.findIndex((stage) => stage.id === currentStageId);
  const after = index >= 0 ? ordered.slice(index + 1) : ordered;
  return after.find((stage) => applicationStatusForStageKind(stage.kind) === "active") ?? null;
}

export function resolvePrimaryAction(input: PrimaryActionInput): PrimaryAction {
  if (input.status === "hired") return { kind: "none" };
  if (input.status === "rejected" || input.status === "withdrawn") {
    return { kind: "reactivate" };
  }
  if (input.stageKind === "offer") {
    if (input.offers.some((offer) => offer.status === "accepted")) return { kind: "hire" };
    if (input.offers.some((offer) => isOpenOfferStatus(offer.status))) {
      return { kind: "reviewOffer" };
    }
    if (input.canManageOffers) return { kind: "createOffer" };
  }
  return { kind: "advance", stage: nextOpenStage(input.stages, input.currentStageId) };
}

function isOpenOfferStatus(status: OfferStatus): boolean {
  return (OPEN_OFFER_STATUSES as readonly OfferStatus[]).includes(status);
}
