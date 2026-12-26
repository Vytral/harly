import { NonexistentLocalTimeError, parseScheduledAt } from "@/features/interviews/shared";

/**
 * The availability check behind the schedule and edit interview dialogs, without
 * React: what to ask, and which answer may still be shown.
 */

export type AvailabilityQuery = {
  date: string;
  time: string;
  durationMins: number;
  /** The lead and the panel. */
  interviewerIds: string[];
  candidateId: string;
  /** The interview being edited, so it does not conflict with itself. */
  excludeInterviewId?: string;
};

export type AvailabilityState<R> =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "checked"; result: R }
  /** The check failed: the time must not read as free. */
  | { status: "unavailable" }
  /** The clocks skip this time; `message` says so. */
  | { status: "invalidTime"; message: string };

/** What to ask for the form's fields, or null while there is no date and time. */
export function availabilityQuery(input: {
  date: string;
  time: string;
  durationMins: number;
  interviewerId: string;
  panelIds: readonly string[];
  candidateId: string;
  excludeInterviewId?: string;
}): AvailabilityQuery | null {
  if (!input.date || !input.time) return null;
  return {
    date: input.date,
    time: input.time,
    durationMins: input.durationMins,
    interviewerIds: [input.interviewerId, ...input.panelIds].filter(Boolean),
    candidateId: input.candidateId,
    ...(input.excludeInterviewId ? { excludeInterviewId: input.excludeInterviewId } : {}),
  };
}

/**
 * Runs checks one query after another. Only the latest one may report: an older,
 * slower answer is dropped, and so is one for fields that were since cleared.
 */
export function createAvailabilityChecker<R extends { error?: string }>({
  check,
  timeZone,
  onState,
}: {
  check: (opts: {
    timeMin: Date;
    timeMax: Date;
    interviewerIds: string[];
    candidateId: string;
    excludeInterviewId?: string;
  }) => Promise<R>;
  timeZone: () => string;
  onState: (state: AvailabilityState<R>) => void;
}) {
  let latest = 0;
  return async (query: AvailabilityQuery | null) => {
    const request = ++latest;
    const report = (state: AvailabilityState<R>) => {
      if (request === latest) onState(state);
    };
    if (!query) return report({ status: "idle" });
    report({ status: "checking" });
    const { date, time, durationMins, ...who } = query;
    try {
      const start = parseScheduledAt(`${date}T${time}`, timeZone());
      const result = await check({
        timeMin: start,
        timeMax: new Date(start.getTime() + durationMins * 60_000),
        ...who,
      });
      report(result.error ? { status: "unavailable" } : { status: "checked", result });
    } catch (error) {
      report(
        error instanceof NonexistentLocalTimeError
          ? { status: "invalidTime", message: error.message }
          : { status: "unavailable" },
      );
    }
  };
}
