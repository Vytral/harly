/**
 * The trigger settings of time triggers and of "run again". Client-safe.
 *
 * Both live in the trigger filter, so they are versioned, approved and rolled
 * back with the graph. They are settings, never compared with a payload.
 */
export const THRESHOLD_KEY = "timeThreshold";
export const RUN_AGAIN_KEY = "runAgain";

/** `timeThreshold` value that means each stage's own time limit. */
export const STAGE_LIMIT = "sla";

/** How late Harly still acts after a moment passed, so an outage is not lost. */
export const CATCH_UP_DAYS = 7;

export const MAX_THRESHOLD_DAYS = 365;
export const MAX_COOLDOWN_DAYS = 365;

export type TimeUnit = "hours" | "days";

export type TriggerSchedule = {
  /** Whether the moment is counted before or after the date it hangs on. */
  direction: "before" | "after";
  units: readonly TimeUnit[];
  defaultThreshold: string;
  /** "0 hours after" means as soon as it happens. */
  allowZero?: true;
  /** `sla` is accepted, and a stage or stage type can narrow the trigger. */
  stage?: true;
};

export type Threshold = { kind: "stageLimit" } | { kind: "after"; amount: number; unit: TimeUnit };

export function parseThreshold(value: unknown, schedule: TriggerSchedule): Threshold | null {
  if (value === STAGE_LIMIT) return schedule.stage ? { kind: "stageLimit" } : null;
  const match = typeof value === "string" ? /^(\d{1,4})([hd])$/.exec(value) : null;
  if (!match) return null;
  const amount = Number(match[1]);
  const unit: TimeUnit = match[2] === "h" ? "hours" : "days";
  if (!schedule.units.includes(unit)) return null;
  if (amount === 0 && !schedule.allowZero) return null;
  if (amount > MAX_THRESHOLD_DAYS * (unit === "hours" ? 24 : 1)) return null;
  return { kind: "after", amount, unit };
}

export function formatThreshold(amount: number, unit: TimeUnit): string {
  return `${amount}${unit === "hours" ? "h" : "d"}`;
}

/** A day is 24 hours, as in "No movement": clock changes move nothing. */
export function thresholdSeconds(amount: number, unit: TimeUnit): number {
  return amount * (unit === "hours" ? 3600 : 86_400);
}

export type ReentryPolicy = {
  scope: "application";
  mode: "once" | "stage" | "cooldown";
  days?: number;
};

/** `once`, `stage`, or `<days>d`. Anything else means every time. */
export function parseRunAgain(value: unknown): ReentryPolicy | null {
  if (value === "once" || value === "stage") return { scope: "application", mode: value };
  const match = typeof value === "string" ? /^(\d{1,3})d$/.exec(value) : null;
  const days = match ? Number(match[1]) : 0;
  if (days < 1 || days > MAX_COOLDOWN_DAYS) return null;
  return { scope: "application", mode: "cooldown", days };
}
