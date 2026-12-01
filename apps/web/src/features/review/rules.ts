/**
 * Review-queue rules: pure, no I/O, safe to import from client components.
 *
 * "My review queue" holds two kinds of work, both for the CURRENT USER only:
 *
 * - Resume review: an ACTIVE application in a `screening` stage (the stage
 *   kind, never the display name) where I have not submitted a scorecard for
 *   that application at its CURRENT stage. Other people's scorecards do not
 *   clear it.
 * - Interview feedback: an interview I was on that has ended, for which I
 *   still owe a scorecard (an `interview_feedback_requests` row). It is cleared
 *   by submitting feedback for that interview, whatever stage the application
 *   has moved to since. Being able to see a candidate is not a reason to be
 *   asked for feedback on them.
 *
 * - Requested feedback: a teammate asked me, from the candidate profile, for
 *   feedback on an application (an `interview_feedback_requests` row with no
 *   interview). It is cleared by submitting any scorecard on that application,
 *   and it shows whatever stage the application is in.
 *
 * An interview-stage application with no interview on the books has nothing to
 * give feedback on yet; it needs scheduling instead and is not in the queue.
 */

export const REVIEW_STAGE_KINDS = ["screening", "interview"] as const;
export type ReviewStageKind = (typeof REVIEW_STAGE_KINDS)[number];

/** An active application currently in a review-type stage. */
export type ReviewStageRow = {
  applicationId: string;
  stageId: string;
  stageName: string;
  kind: ReviewStageKind;
  /** At least one non-canceled interview exists for the application. */
  hasInterview: boolean;
  /** I am on an ended interview of this application and have not given feedback. */
  owesInterviewFeedback?: boolean;
  /** A teammate asked me for feedback on this application and I have not given it. */
  owesRequestedFeedback?: boolean;
};

/** A scorecard the current user authored. */
export type MyScorecard = {
  applicationId: string | null;
  stageId: string | null;
  stageName: string | null;
};

const byStageId = (applicationId: string, stageId: string) => `${applicationId}::id:${stageId}`;
// Scorecards written before stage ids were stored (or whose stage row was
// later removed) only carry the stage name.
const byStageName = (applicationId: string, stageName: string) =>
  `${applicationId}::name:${stageName}`;

/** Index of the scorecards the current user already submitted. */
export function indexMyScorecards(scorecards: readonly MyScorecard[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const card of scorecards) {
    if (!card.applicationId) continue;
    if (card.stageId) keys.add(byStageId(card.applicationId, card.stageId));
    else if (card.stageName) keys.add(byStageName(card.applicationId, card.stageName));
  }
  return keys;
}

function reviewedByMe(row: ReviewStageRow, mine: ReadonlySet<string>): boolean {
  return (
    mine.has(byStageId(row.applicationId, row.stageId)) ||
    mine.has(byStageName(row.applicationId, row.stageName))
  );
}

/** The current user owes a review: resume review in screening, or feedback on an interview they were on. */
export function isPendingMyReview(row: ReviewStageRow, mine: ReadonlySet<string>): boolean {
  if (row.owesRequestedFeedback) return true;
  if (row.kind === "interview") return Boolean(row.owesInterviewFeedback);
  return !reviewedByMe(row, mine);
}

/** Interview stage, but no interview has been scheduled yet. */
export function needsScheduling(row: ReviewStageRow): boolean {
  return row.kind === "interview" && !row.hasInterview;
}

/**
 * Home splits the queue in two sections: feedback I owe (on an interview I was
 * on, or because a teammate asked) and resumes waiting for my screening
 * review. Every queue item belongs to exactly one section.
 */
export type ReviewQueueSection = "feedback" | "review";
export type ReviewQueueAction = "interviewFeedback" | "resumeReview" | "requestedFeedback";

export function reviewQueueSection(action: ReviewQueueAction): ReviewQueueSection {
  return action === "resumeReview" ? "review" : "feedback";
}

/** The review queue itself. Candidates open in queue mode from here. */
export const REVIEW_QUEUE_HREF = "/dashboard/candidates?queue=review";

/** A candidate's application, opened in queue mode. */
export function reviewApplicationHref(candidateId: string, applicationId: string): string {
  return `/dashboard/candidates/${candidateId}?queue=review&application=${applicationId}`;
}
