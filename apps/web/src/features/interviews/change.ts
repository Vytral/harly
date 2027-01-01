import type { Interview } from "@harly/db";

/**
 * What an edit changed. Only time, duration, mode, location and people touch
 * the providers and the candidate; the rest is internal bookkeeping. A real
 * diff means saving the edit form without touching those fields leaves the
 * Zoom or Teams meeting and the candidate's inbox alone.
 */
export type InterviewChange = {
  /** Start time or duration. */
  time: boolean;
  mode: boolean;
  location: boolean;
  /** Lead or panel. */
  people: boolean;
  title: boolean;
  type: boolean;
  notes: boolean;
  candidateMessage: boolean;
};

export type InterviewShape = Pick<
  Interview,
  | "scheduledAt"
  | "durationMins"
  | "mode"
  | "location"
  | "title"
  | "type"
  | "notes"
  | "candidateMessage"
  | "interviewerId"
>;

export const EVERYTHING_CHANGED: InterviewChange = {
  time: true,
  mode: true,
  location: true,
  people: true,
  title: true,
  type: true,
  notes: true,
  candidateMessage: true,
};

export const NOTHING_CHANGED: InterviewChange = {
  time: false,
  mode: false,
  location: false,
  people: false,
  title: false,
  type: false,
  notes: false,
  candidateMessage: false,
};

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = new Set(a);
  return b.every((id) => left.has(id));
}

export function diffInterview(
  before: InterviewShape & { panelIds: readonly string[] },
  after: InterviewShape & { panelIds: readonly string[] },
): InterviewChange {
  return {
    time:
      before.scheduledAt.getTime() !== after.scheduledAt.getTime() ||
      before.durationMins !== after.durationMins,
    mode: before.mode !== after.mode,
    location: (before.location ?? null) !== (after.location ?? null),
    people:
      (before.interviewerId ?? null) !== (after.interviewerId ?? null) ||
      !sameSet(before.panelIds, after.panelIds),
    title: (before.title ?? null) !== (after.title ?? null),
    type: before.type !== after.type,
    notes: (before.notes ?? null) !== (after.notes ?? null),
    candidateMessage:
      (before.candidateMessage ?? null) !== (after.candidateMessage ?? null),
  };
}

export function hasAnyChange(change: InterviewChange): boolean {
  return Object.values(change).some(Boolean);
}

/** Changes that move or recreate the meeting at a video or calendar provider. */
export function touchesProviders(change: InterviewChange): boolean {
  return change.time || change.mode || change.location || change.people;
}

/** Changes the candidate would notice in the invitation. */
export function changesWhatCandidateSees(change: InterviewChange): boolean {
  return change.time || change.mode || change.location;
}

/** Changes worth a calendar update without recreating anything. */
export function touchesCalendarEvent(change: InterviewChange): boolean {
  return (
    touchesProviders(change) ||
    change.title ||
    change.type ||
    change.candidateMessage
  );
}
