import { applicationStatusForStageKind, type StageKind } from "@harly/db/stage-kind";

import {
  interviewTiming,
  isOpenOffer,
  type ApplicationStatus,
  type GateInterview,
  type GateOffer,
} from "@/features/applications/next-steps";
import { daysInStage, effectiveSlaDays } from "@/features/pipeline/sla";

/**
 * What a recruiter needs to see about one application at a glance: the
 * header's summary strip and the application progress card read this. Pure
 * (no database, no React) so it is tested as a table.
 */

export type SummaryInterview = GateInterview & {
  title?: string | null;
  interviewerName?: string | null;
  interviewerImage?: string | null;
  /** Who owes feedback on it and who gave it. */
  feedback?: ReadonlyArray<{ status: "pending" | "submitted" | "waived" }>;
};

export type SummaryOffer = GateOffer & { expiresAt?: string | null };

/** The interview line of the strip. */
export type InterviewSummary =
  /** One or more interviews ended and nobody recorded completed / no-show. */
  | { kind: "needsOutcome"; count: number; interview: SummaryInterview }
  /** The next interview still to happen. */
  | { kind: "upcoming"; interview: SummaryInterview }
  | { kind: "none" };

export type ApplicationSummary = {
  /** Whole days in the current stage; null for a closed application. */
  daysInStage: number | null;
  /** The SLA of the current stage (its own, else the default). */
  slaDays: number;
  overSla: boolean;
  interview: InterviewSummary;
  /** Interview feedback given vs. asked for; null when nobody was asked. */
  feedback: { submitted: number; expected: number } | null;
  /** The offer the strip shows: the open one, else the accepted one, else the latest. */
  offer: SummaryOffer | null;
  /** Newest activity on the application (or on the candidate), ISO. */
  lastActivityAt: string | null;
};

const time = (value: string | Date) => new Date(value).getTime();

export function summarizeApplication(input: {
  status: ApplicationStatus;
  stageEnteredAt: string | Date | null;
  stageSlaDays: number | null;
  interviews: readonly SummaryInterview[];
  /** Newest first, as the offers list returns them. */
  offers: readonly SummaryOffer[];
  activity: ReadonlyArray<{ createdAt: string | Date }>;
  now: Date;
}): ApplicationSummary {
  const slaDays = effectiveSlaDays(input.stageSlaDays);
  const days =
    input.status === "active" && input.stageEnteredAt
      ? daysInStage(input.stageEnteredAt, input.now)
      : null;

  const byStart = [...input.interviews].sort((a, b) => time(a.scheduledAt) - time(b.scheduledAt));
  const unresolved = byStart.filter(
    (interview) => interviewTiming(interview, input.now) === "needsOutcome",
  );
  const upcoming = byStart.find((interview) => interviewTiming(interview, input.now) === "upcoming");
  const interview: InterviewSummary =
    unresolved.length > 0
      ? { kind: "needsOutcome", count: unresolved.length, interview: unresolved[0]! }
      : upcoming
        ? { kind: "upcoming", interview: upcoming }
        : { kind: "none" };

  let submitted = 0;
  let expected = 0;
  for (const item of input.interviews) {
    for (const entry of item.feedback ?? []) {
      if (entry.status === "waived") continue;
      expected += 1;
      if (entry.status === "submitted") submitted += 1;
    }
  }

  const offer =
    input.offers.find(isOpenOffer) ??
    input.offers.find((candidate) => candidate.status === "accepted") ??
    input.offers[0] ??
    null;

  const lastActivity = input.activity.reduce<number | null>((latest, item) => {
    const at = time(item.createdAt);
    return latest === null || at > latest ? at : latest;
  }, null);

  return {
    daysInStage: days,
    slaDays,
    overSla: days !== null && days >= slaDays,
    interview,
    feedback: expected > 0 ? { submitted, expected } : null,
    offer,
    lastActivityAt: lastActivity === null ? null : new Date(lastActivity).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Application progress (the right-rail timeline)
// ---------------------------------------------------------------------------

export type ProgressStage = { id: string; name: string; kind: StageKind; order: number };

export type ProgressStep = {
  stage: ProgressStage;
  state: "done" | "current" | "todo";
  /** When the application (last) entered this stage, when known. */
  enteredAt: string | null;
};

/**
 * The job's open stages in pipeline order, each marked done / current / todo,
 * with the date the application entered it: the latest move into the stage,
 * and for the first stage the date it applied. Terminal stages (hired,
 * rejected, withdrawn) are not steps; a closed application keeps the steps it
 * went through as done and has no current step.
 */
export function applicationProgress(input: {
  stages: readonly ProgressStage[];
  currentStageId: string | null;
  status: ApplicationStatus;
  appliedAt: string | Date;
  /** Stage moves, oldest first. */
  moves: ReadonlyArray<{ stageId: string; at: string | Date }>;
}): ProgressStep[] {
  const open = [...input.stages]
    .sort((a, b) => a.order - b.order)
    .filter((stage) => applicationStatusForStageKind(stage.kind) === "active");
  if (open.length === 0) return [];

  const enteredAt = new Map<string, string>();
  for (const move of input.moves) enteredAt.set(move.stageId, new Date(move.at).toISOString());
  const firstId = open[0]!.id;
  if (!enteredAt.has(firstId)) enteredAt.set(firstId, new Date(input.appliedAt).toISOString());

  const currentIndex = open.findIndex((stage) => stage.id === input.currentStageId);
  // A closed application sits on a terminal stage: the last open stage it
  // entered is the furthest it got.
  const reachedIndex =
    currentIndex >= 0
      ? currentIndex
      : open.reduce((furthest, stage, index) => (enteredAt.has(stage.id) ? index : furthest), 0);
  const isClosed = input.status !== "active" || currentIndex < 0;

  return open.map((stage, index) => ({
    stage,
    state:
      index < reachedIndex || (isClosed && index === reachedIndex)
        ? "done"
        : index === reachedIndex
          ? "current"
          : "todo",
    enteredAt: index <= reachedIndex ? (enteredAt.get(stage.id) ?? null) : null,
  }));
}
