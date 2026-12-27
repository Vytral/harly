/**
 * What a candidate is told about what happens next and by when. Pure and safe
 * for the client. Every date shown to a candidate comes from here: nothing is
 * shown that the company did not configure, and a date that has passed is
 * never shown.
 *
 * Inputs must already be masked (`asCandidateSees`): a date worked out from a
 * held rejection would give it away.
 */

/** The calendar date of a moment in a time zone, as `YYYY-MM-DD`. */
export function calendarDay(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * The date news is expected by: whole calendar days after the day the step
 * began, where the candidate is, so a daylight saving change cannot move it.
 * `overdue` from the following day on.
 */
export function expectedBy(input: { enteredAt: Date; days: number; now: Date; timeZone: string }) {
  const [year, month, day] = calendarDay(input.enteredAt, input.timeZone).split("-").map(Number);
  const by = new Date(Date.UTC(year!, month! - 1, day! + input.days)).toISOString().slice(0, 10);
  return { by, overdue: calendarDay(input.now, input.timeZone) > by };
}

export type StageStay = { toStageId: string; createdAt: Date };

/**
 * When the step the candidate sees began: the first entry of the latest
 * unbroken run of history entries that read as that step. Moves to an outcome
 * stage are ignored, so a rejection that was undone, or one still held back,
 * does not restart the clock. Null when history does not say.
 */
export function stepEnteredAt(input: {
  /** Oldest first. */
  history: readonly StageStay[];
  visibleStageId: string;
  /** The stage a candidate is shown for a real one, or null for an outcome stage. */
  shownAs: (stageId: string) => string | null | undefined;
}): Date | null {
  let since: Date | null = null;
  for (const entry of input.history) {
    const shown = input.shownAs(entry.toStageId);
    if (shown === null) continue;
    since = shown === input.visibleStageId ? (since ?? entry.createdAt) : null;
  }
  return since;
}
