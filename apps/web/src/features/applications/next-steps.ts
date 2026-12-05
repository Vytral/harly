import {
  applicationStatusForStageKind,
  type StageKind,
} from "@harly/db/stage-kind";

import { OPEN_OFFER_STATUSES, type OfferStatus } from "@/features/offers/shared";

/**
 * What can be done with an application right now, and what the next step is.
 *
 * This module is the single rule table for step gating. The candidate header,
 * the ⋯ menus, the pipeline row menu and bulk bar, the candidates directory,
 * the Offers and Interviews tabs AND the server checks (offer creation, the
 * hire gate in the transition core, interview feedback, feedback requests) all
 * read the predicates below, so the UI never offers what the server refuses.
 *
 * Every rule follows stored state, never a stage name:
 *  - the *phase*: the stage kind, where a `custom` stage inherits the nearest
 *    preceding non-custom stage of the pipeline (`phaseKind`);
 *  - the application status;
 *  - the application's offers (open = draft or sent, see OPEN_OFFER_STATUSES);
 *  - its interviews (upcoming, ended without an outcome, closed).
 *
 * Kept pure (no database, no React) so it runs on both sides and is tested as
 * a table (`next-steps.test.ts`).
 */

export type ApplicationStatus = "active" | "hired" | "rejected" | "withdrawn";

/** A stage kind that decides gating: never `custom`. */
export type PhaseKind = Exclude<StageKind, "custom">;

/** Longest reason accepted for a hire without an accepted offer. */
export const MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH = 500;

/** Why an action is not available. Each code has an English message in `en.json`. */
export type GateReason =
  /** The application is hired, rejected or withdrawn. */
  | "applicationClosed"
  /** An offer belongs to the Offer stage; the application is not there yet. */
  | "beforeOfferStage"
  /** A draft or sent offer already exists for the application. */
  | "openOfferExists"
  /** Hiring needs an accepted offer (or the explicit "hire without an offer" path). */
  | "needsAcceptedOffer"
  /** The draft offer waits for an approver. */
  | "awaitingApproval"
  /** Interview feedback opens once the interview has ended. */
  | "afterInterviewEnds"
  /** The interview was canceled or the candidate did not show up. */
  | "interviewNotHeld"
  /** Nobody else can see the job and give feedback. */
  | "noReviewers"
  /** The viewer lacks the permission for this action. */
  | "noPermission";

export type ActionState =
  | { state: "allowed" }
  | { state: "disabled"; reason: GateReason }
  /** Not part of this phase or state; `reason` says why when there is one to tell. */
  | { state: "hidden"; reason?: GateReason };

const ALLOWED: ActionState = { state: "allowed" };
const hidden = (reason?: GateReason): ActionState =>
  reason ? { state: "hidden", reason } : { state: "hidden" };
const disabled = (reason: GateReason): ActionState => ({ state: "disabled", reason });

// ---------------------------------------------------------------------------
// Phase: custom stages inherit the nearest preceding non-custom stage
// ---------------------------------------------------------------------------

export type PhaseStage = { id: string; kind: StageKind; order: number };

/**
 * The stage kind an application's gates follow. A `custom` stage takes the
 * kind of the nearest preceding non-custom stage in pipeline order (a
 * "Reference check" after Offer gates like Offer); one with nothing before it
 * gates like Applied. Pass every stage of the job you have, archived included,
 * so an application parked in an archived custom stage still resolves.
 */
export function phaseKind(input: {
  stages: readonly PhaseStage[];
  currentStageId: string | null;
  /** Kind of the current stage when known (it may be missing from `stages`). */
  currentKind?: StageKind | null;
}): PhaseKind {
  const ordered = [...input.stages].sort((a, b) => a.order - b.order);
  const index = ordered.findIndex((stage) => stage.id === input.currentStageId);
  const current = index >= 0 ? ordered[index]!.kind : (input.currentKind ?? null);
  if (current && current !== "custom") return current;
  if (index < 0) return "applied";
  for (let i = index - 1; i >= 0; i -= 1) {
    const kind = ordered[i]!.kind;
    if (kind !== "custom") return kind;
  }
  return "applied";
}

/** The phase has reached the offer step (offer, or a hired stage). */
export function phaseAllowsOffers(phase: PhaseKind): boolean {
  return phase === "offer" || phase === "hired";
}

// ---------------------------------------------------------------------------
// Offers and interviews as the rules see them
// ---------------------------------------------------------------------------

export type GateOffer = {
  id?: string;
  status: OfferStatus;
  /** Approval of the current terms; `pending` while an approver must answer. */
  approvalStatus?: "pending" | "approved" | "rejected" | null;
  /** The draft may be sent (no approval required, or the current terms are approved). */
  readyToSend?: boolean;
};

export function isOpenOffer(offer: Pick<GateOffer, "status">): boolean {
  return (OPEN_OFFER_STATUSES as readonly OfferStatus[]).includes(offer.status);
}

export function hasAcceptedOffer(offers: ReadonlyArray<Pick<GateOffer, "status">>): boolean {
  return offers.some((offer) => offer.status === "accepted");
}

export type InterviewStatus = "scheduled" | "completed" | "canceled" | "no_show";

export type GateInterview = {
  id: string;
  status: InterviewStatus;
  scheduledAt: string | Date;
  durationMins: number;
};

/** Where an interview stands at `now`. */
export type InterviewTiming =
  | "upcoming"
  /** Scheduled, its end has passed, and nobody recorded completed / no-show. */
  | "needsOutcome"
  | "completed"
  | "no_show"
  | "canceled";

export function interviewEndsAt(interview: Pick<GateInterview, "scheduledAt" | "durationMins">): Date {
  return new Date(new Date(interview.scheduledAt).getTime() + interview.durationMins * 60_000);
}

export function interviewTiming(
  interview: Pick<GateInterview, "status" | "scheduledAt" | "durationMins">,
  now: Date,
): InterviewTiming {
  if (interview.status !== "scheduled") return interview.status;
  return interviewEndsAt(interview).getTime() <= now.getTime() ? "needsOutcome" : "upcoming";
}

// ---------------------------------------------------------------------------
// Single rules, shared with the server checks
// ---------------------------------------------------------------------------

/**
 * Creating an offer: the application is active, its phase is offer or hired,
 * and it has no open (draft or sent) offer. Null means allowed.
 */
export function offerCreationBlock(input: {
  status: ApplicationStatus;
  phase: PhaseKind;
  offers: ReadonlyArray<Pick<GateOffer, "status">>;
}): Extract<GateReason, "applicationClosed" | "beforeOfferStage" | "openOfferExists"> | null {
  if (input.status !== "active") return "applicationClosed";
  if (!phaseAllowsOffers(input.phase)) return "beforeOfferStage";
  if (input.offers.some(isOpenOffer)) return "openOfferExists";
  return null;
}

/**
 * Hiring: an accepted offer on the application, unless the hire goes through
 * the explicit "hire without an offer" path, which records a reason.
 */
export function hireBlock(input: {
  status: ApplicationStatus;
  offers: ReadonlyArray<Pick<GateOffer, "status">>;
}): Extract<GateReason, "applicationClosed" | "needsAcceptedOffer"> | null {
  if (input.status !== "active") return "applicationClosed";
  if (!hasAcceptedOffer(input.offers)) return "needsAcceptedOffer";
  return null;
}

/**
 * Lists and bulk bars know, per application, its status and whether it has an
 * accepted offer. A bulk hire runs only when every selected application
 * qualifies (the server runs it all-or-nothing); null means it may.
 */
export function bulkHireBlock(
  rows: ReadonlyArray<{ status: ApplicationStatus; hasAcceptedOffer: boolean }>,
): Extract<GateReason, "applicationClosed" | "needsAcceptedOffer"> | null {
  if (rows.some((row) => row.status !== "active")) return "applicationClosed";
  if (rows.some((row) => !row.hasAcceptedOffer)) return "needsAcceptedOffer";
  return null;
}

/** The reason given for a hire without an accepted offer, or null when unusable. */
export function normalizeHireWithoutOfferReason(reason: string | null | undefined): string | null {
  const trimmed = reason?.trim() ?? "";
  if (!trimmed || trimmed.length > MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH) return null;
  return trimmed;
}

/**
 * Feedback (a scorecard) for one interview: once it is completed or its end
 * time has passed. Never for a canceled interview or a no-show.
 */
export function interviewFeedbackBlock(
  interview: Pick<GateInterview, "status" | "scheduledAt" | "durationMins">,
  now: Date,
): Extract<GateReason, "afterInterviewEnds" | "interviewNotHeld"> | null {
  switch (interviewTiming(interview, now)) {
    case "completed":
    case "needsOutcome":
      return null;
    case "upcoming":
      return "afterInterviewEnds";
    case "canceled":
    case "no_show":
      return "interviewNotHeld";
  }
}

/** Asking teammates for feedback: only while the application is open. */
export function feedbackRequestBlock(status: ApplicationStatus): "applicationClosed" | null {
  return status === "active" ? null : "applicationClosed";
}

// ---------------------------------------------------------------------------
// The full action set for one application
// ---------------------------------------------------------------------------

export type ApplicationActionId =
  /** Move to the next open stage, or pick any stage from the menu. */
  | "moveStage"
  | "reject"
  | "withdraw"
  | "reactivate"
  /** Hire with an accepted offer. */
  | "hire"
  /** Hire without an accepted offer: needs a reason, recorded in history. */
  | "hireWithoutOffer"
  | "createOffer"
  /** From the interview phase: move to the Offer stage, then draft the offer. */
  | "moveToOfferAndDraft"
  | "scheduleInterview"
  | "requestFeedback"
  /** Stage-level evaluation (not tied to an interview). */
  | "evaluate";

export type ApplicationPermissions = {
  /** candidates:move */
  canMove: boolean;
  /** candidates:reject */
  canReject: boolean;
  /** candidates:edit: hire, withdraw, reactivate */
  canEdit: boolean;
  /** offers:manage */
  canManageOffers: boolean;
  /** collab:write */
  canRequestFeedback: boolean;
};

export type ApplicationGateInput = {
  status: ApplicationStatus;
  phase: PhaseKind;
  offers: readonly GateOffer[];
  interviews: readonly GateInterview[];
  /** The job has an active Offer-kind stage to move to. */
  hasOfferStage: boolean;
  permissions: ApplicationPermissions;
  /** Teammates who could be asked for feedback; unknown when omitted. */
  eligibleReviewerCount?: number;
  now: Date;
};

export type ApplicationActions = Record<ApplicationActionId, ActionState> & {
  /** The Offers tab: an offer exists, or the phase is offer / hired. */
  offersTab: boolean;
};

export function applicationActions(input: ApplicationGateInput): ApplicationActions {
  const { status, phase, offers, permissions } = input;
  const active = status === "active";
  const whenActive = (allowedByPermission: boolean): ActionState =>
    !active ? hidden("applicationClosed") : allowedByPermission ? ALLOWED : hidden("noPermission");

  const offerBlock = offerCreationBlock({ status, phase, offers });
  const createOffer: ActionState = !permissions.canManageOffers
    ? hidden("noPermission")
    : offerBlock
      ? hidden(offerBlock)
      : ALLOWED;

  const moveToOfferAndDraft: ActionState =
    !active
      ? hidden("applicationClosed")
      : !permissions.canManageOffers || !permissions.canMove
        ? hidden("noPermission")
        : phase !== "interview" || !input.hasOfferStage
          ? hidden("beforeOfferStage")
          : offers.some(isOpenOffer)
            ? hidden("openOfferExists")
            : ALLOWED;

  const hireGate = hireBlock({ status, offers });
  const hire: ActionState = !active
    ? hidden("applicationClosed")
    : !permissions.canEdit
      ? hidden("noPermission")
      : hireGate
        ? disabled(hireGate)
        : ALLOWED;
  // The explicit path only exists while the regular one is blocked by the offer rule.
  const hireWithoutOffer: ActionState = !active
    ? hidden("applicationClosed")
    : !permissions.canEdit
      ? hidden("noPermission")
      : hireGate === "needsAcceptedOffer"
        ? ALLOWED
        : hidden("needsAcceptedOffer");

  const feedbackBlock = feedbackRequestBlock(status);
  const requestFeedback: ActionState = feedbackBlock
    ? hidden(feedbackBlock)
    : !permissions.canRequestFeedback
      ? hidden("noPermission")
      : input.eligibleReviewerCount === 0
        ? disabled("noReviewers")
        : ALLOWED;

  return {
    moveStage: whenActive(permissions.canMove),
    reject: whenActive(permissions.canReject),
    withdraw: whenActive(permissions.canEdit),
    reactivate:
      status === "rejected" || status === "withdrawn"
        ? permissions.canEdit
          ? ALLOWED
          : hidden("noPermission")
        : hidden(),
    hire,
    hireWithoutOffer,
    createOffer,
    moveToOfferAndDraft,
    scheduleInterview: active ? ALLOWED : hidden("applicationClosed"),
    requestFeedback,
    evaluate: active ? ALLOWED : hidden("applicationClosed"),
    offersTab: offers.length > 0 || phaseAllowsOffers(phase),
  };
}

// ---------------------------------------------------------------------------
// Next step (the header's primary action)
// ---------------------------------------------------------------------------

export type NextStageOption = { id: string; name: string; kind: StageKind; order: number };

export type NextStep =
  /** Hired: nothing left to decide. */
  | { kind: "none" }
  /** Rejected or withdrawn: reopen it (when the viewer may). */
  | { kind: "reactivate" }
  /** An interview ended without an outcome: record completed / no-show. */
  | { kind: "recordOutcome"; interviewId: string }
  /** Offer phase, no live offer: draft one (`again` after a declined / expired one). */
  | { kind: "createOffer"; again: boolean }
  /** A draft that may be sent. */
  | { kind: "sendOffer"; offerId: string | null }
  /** A draft whose terms need an approval that nobody asked for yet. */
  | { kind: "requestApproval"; offerId: string | null }
  /** A draft waiting for an approver: shown disabled. */
  | { kind: "awaitingApproval"; offerId: string | null }
  /** The offer is out with the candidate: record their answer. */
  | { kind: "recordDecision"; offerId: string | null }
  /** The offer was accepted: hiring is what is left. */
  | { kind: "hire" }
  /** Interview phase with no upcoming interview: schedule one. */
  | { kind: "schedule" }
  /** Move on; `stage` is the next open stage, or null when only the menu applies. */
  | { kind: "advance"; stage: NextStageOption | null };

export type NextStepInput = ApplicationGateInput & {
  /** Active stages of the job, for the next open stage. */
  stages: readonly NextStageOption[];
  currentStageId: string | null;
};

/** The next stage after the current one that is still part of the open pipeline. */
export function nextOpenStage<T extends NextStageOption>(
  stages: readonly T[],
  currentStageId: string | null,
): T | null {
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  const index = ordered.findIndex((stage) => stage.id === currentStageId);
  const after = index >= 0 ? ordered.slice(index + 1) : ordered;
  return after.find((stage) => applicationStatusForStageKind(stage.kind) === "active") ?? null;
}

/**
 * The one next step for the application, in priority order:
 * closed → reactivate (hired → none); an interview needs an outcome → record
 * it; offer phase → by the latest offer (none → create, draft → send or
 * awaiting approval, sent → record decision, accepted → hire, declined /
 * expired / withdrawn → create a new one); interview phase without an upcoming
 * interview → schedule; otherwise advance to the next open stage.
 */
export function resolveNextStep(input: NextStepInput): NextStep {
  if (input.status === "hired") return { kind: "none" };
  if (input.status !== "active") {
    return input.permissions.canEdit ? { kind: "reactivate" } : { kind: "none" };
  }

  const timings = input.interviews.map((interview) => ({
    interview,
    timing: interviewTiming(interview, input.now),
  }));
  const unresolved = timings
    .filter((entry) => entry.timing === "needsOutcome")
    .sort(
      (a, b) =>
        new Date(a.interview.scheduledAt).getTime() - new Date(b.interview.scheduledAt).getTime(),
    )[0];
  if (unresolved) return { kind: "recordOutcome", interviewId: unresolved.interview.id };

  const advance: NextStep = {
    kind: "advance",
    stage: nextOpenStage(input.stages, input.currentStageId),
  };

  if (phaseAllowsOffers(input.phase)) {
    if (hasAcceptedOffer(input.offers)) {
      return input.permissions.canEdit ? { kind: "hire" } : advance;
    }
    if (input.permissions.canManageOffers) {
      const open = input.offers.find(isOpenOffer);
      if (open?.status === "sent") return { kind: "recordDecision", offerId: open.id ?? null };
      if (open?.status === "draft") {
        const offerId = open.id ?? null;
        if (open.approvalStatus === "pending") return { kind: "awaitingApproval", offerId };
        if (open.readyToSend === false) return { kind: "requestApproval", offerId };
        return { kind: "sendOffer", offerId };
      }
      return { kind: "createOffer", again: input.offers.length > 0 };
    }
    return advance;
  }

  if (
    input.phase === "interview" &&
    !timings.some((entry) => entry.timing === "upcoming")
  ) {
    return { kind: "schedule" };
  }
  return advance;
}
