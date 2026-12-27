/** Client-safe contracts of the review session: sources, cards and decisions. */
import type { ScoreFacts } from "@/lib/evaluation/score-facts";
import type { ApplicationOutcome } from "@harly/db";
import type { StageKind } from "@harly/db/stage-kind";

import type { RejectionReasonOption, RejectionTemplateOption } from "@/features/rejection-reasons/shared";

export const REVIEW_PATH = "/dashboard/review";
/** The most people one session holds. */
export const REVIEW_SESSION_LIMIT = 500;
/** `review_rejection_hold_minutes`: NULL means this. */
export const DEFAULT_HOLD_MINUTES = 10;
export const MAX_HOLD_MINUTES = 24 * 60;

/** Where the people of a session come from. */
export type ReviewSource =
  | { kind: "queue" }
  /** `search` is the pipeline's filters: the session holds what the stage shows. */
  | { kind: "stage"; jobId: string; stageId: string; search?: string }
  /** A filtered candidate list, `search` being its query string. */
  | { kind: "filter"; search: string }
  | { kind: "today" }
  | { kind: "ids"; applicationIds: string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** The source named by the page's query string, or null when it names none. */
export function parseReviewSource(params: {
  source?: string | null;
  job?: string | null;
  stage?: string | null;
  ids?: string | null;
  search?: string | null;
}): ReviewSource | null {
  switch (params.source ?? "queue") {
    case "queue":
      return { kind: "queue" };
    case "today":
      return { kind: "today" };
    case "stage":
      return isUuid(params.job) && isUuid(params.stage)
        ? {
            kind: "stage",
            jobId: params.job,
            stageId: params.stage,
            ...(params.search ? { search: params.search } : {}),
          }
        : null;
    case "filter":
      return { kind: "filter", search: params.search ?? "" };
    case "ids": {
      const applicationIds = [...new Set((params.ids ?? "").split(",").filter(isUuid))];
      return applicationIds.length > 0
        ? { kind: "ids", applicationIds: applicationIds.slice(0, REVIEW_SESSION_LIMIT) }
        : null;
    }
    default:
      return null;
  }
}

export function reviewSessionHref(source: ReviewSource): string {
  const params = new URLSearchParams({ source: source.kind });
  if (source.kind === "stage") {
    params.set("job", source.jobId);
    params.set("stage", source.stageId);
  }
  if ((source.kind === "stage" || source.kind === "filter") && source.search) {
    params.set("search", source.search);
  }
  if (source.kind === "ids") params.set("ids", source.applicationIds.join(","));
  return `${REVIEW_PATH}?${params}`;
}

/** What a decision is checked against: the state the screen showed. */
export type ReviewState = { stageId: string; status: ApplicationOutcome };

export type ReviewItem = ReviewState & { applicationId: string; candidateId: string };

export type ReviewSessionData = {
  workspaceId: string;
  userId: string;
  items: ReviewItem[];
  /** How many matched; more than `items.length` when the session was capped. */
  total: number;
  /** "Backend Engineer · Applied" for a stage source. */
  title: string | null;
  holdMinutes: number;
  /** A rejected candidate sees it in their portal as soon as they may. */
  portalShowsStatus: boolean;
  /** Null when the person may not reject. */
  rejection: {
    reasons: RejectionReasonOption[];
    templates: RejectionTemplateOption[];
    defaultTemplateId: string;
  } | null;
  members: { userId: string; name: string }[];
  /** The viewer may ask colleagues for their feedback. */
  canAskFeedback: boolean;
};

export type ReviewStage = { id: string; name: string; kind: StageKind };

export type ReviewCard = {
  applicationId: string;
  candidateId: string;
  firstName: string;
  name: string;
  hasEmail: boolean;
  headline: string | null;
  location: string | null;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  source: string | null;
  tags: string[];
  appliedAt: string;
  job: { id: string; title: string };
  stage: ReviewStage;
  status: ApplicationOutcome;
  /** Stages a person can be moved to: decisions have their own actions. */
  moveTargets: ReviewStage[];
  nextStage: ReviewStage | null;
  answers: { id: string; label: string; answer: string }[];
  coverLetter: string | null;
  resume: { url: string; name: string; type: string | null } | null;
  parsed: {
    summary: string | null;
    skills: string[];
    experience: { title: string; company: string; period: string | null }[];
  } | null;
  /** The same person's other applications, inside the viewer's scope. */
  history: {
    applicationId: string;
    jobTitle: string;
    stageName: string;
    status: ApplicationOutcome;
    appliedAt: string;
    reasonLabel: string | null;
  }[];
  myScorecard: { rating: "strong" | "mixed" | "weak"; comment: string | null } | null;
  evaluation: (ScoreFacts & {
    recommendation: string | null;
    summary: string | null;
  }) | null;
  /**
   * What the stage email rule does with a move to each target stage: nothing is
   * offered when it is `off`, and it starts on when `automatic`.
   */
  moveEmail: Record<string, { off: boolean; automatic: boolean }>;
  /** Blind feedback: the viewer owes feedback on this application. */
  evaluationHidden?: boolean;
  /** A rejection withdraws it at once, so it cannot be held. */
  hasSentOffer: boolean;
  upcomingInterviews: number;
  interviewToday: string | null;
  lastChange: { actorName: string | null; isMe: boolean; at: string } | null;
  can: { move: boolean; reject: boolean; reactivate: boolean; score: boolean; task: boolean };
};

export type ReviewDecision =
  | {
      kind: "reject";
      reasonCode: string;
      sendEmail: boolean;
      /** Null sends Harly's built-in email. */
      templateId: string | null;
      /** The recruiter was told the sent offer is withdrawn and cannot be undone. */
      acknowledgeOfferWithdrawal?: boolean;
    }
  /** Without `notifyCandidate` the workspace rule decides. */
  | { kind: "move"; toStageId: string; notifyCandidate?: boolean };

/** What undoing a decision needs, all of it checked again on the server. */
export type UndoToken =
  | { kind: "reject"; rejectionId: string; previous: ReviewState; current: ReviewState }
  | { kind: "move"; historyId: string; previous: ReviewState; current: ReviewState };

export type DecisionResult =
  | {
      ok: true;
      state: ReviewState;
      stageName: string;
      undo: UndoToken;
      /** An email to the candidate was queued or sent. */
      emailed: boolean;
      /** When a held email leaves, exactly as the outbox holds it; null sends at once. */
      sendAt: string | null;
      withdrawnOffers: number;
      cancelledInterviews: number;
      emailWarning: string | null;
    }
  | {
      ok: false;
      reason: "conflict" | "offerNeedsConfirmation" | "notAllowed" | "refused";
      message?: string;
    };

export type UndoResult =
  | {
      ok: true;
      state: ReviewState;
      /** The previous stage no longer exists, so they went to another open one. */
      stageChanged: boolean;
      /** The candidate may have seen the rejection in their portal. */
      portalMayHaveShown: boolean;
      withdrawnOffers: number;
      cancelledInterviews: number;
    }
  | { ok: false; reason: "emailSent" | "emailSending" | "conflict" | "notAllowed" | "refused" };
