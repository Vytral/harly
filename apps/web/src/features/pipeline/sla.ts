/**
 * Per-stage SLA: how long an active application may sit in a stage before it
 * counts as "no movement". One definition for the board card, the list rows,
 * the pipeline summary, the directory filter and the dashboard widget. Pure,
 * so client components can import it; the SQL twin is `sla-sql.ts`.
 */

/** Used when a stage has no SLA of its own. */
export const DEFAULT_STAGE_SLA_DAYS = 14;
export const MAX_STAGE_SLA_DAYS = 365;

const DAY_MS = 86_400_000;

/** The SLA that applies to a stage: its own when set, else the default. */
export function effectiveSlaDays(slaDays: number | null | undefined): number {
  return slaDays != null && slaDays >= 1 ? slaDays : DEFAULT_STAGE_SLA_DAYS;
}

/** Whole days since the application entered its stage. */
export function daysInStage(enteredAt: Date | string, now: Date = new Date()): number {
  const entered = typeof enteredAt === "string" ? new Date(enteredAt) : enteredAt;
  return Math.max(0, Math.floor((now.getTime() - entered.getTime()) / DAY_MS));
}

/** Over SLA once the full SLA has elapsed. Only active applications can be over SLA. */
export function isOverSla(input: {
  status: string;
  enteredAt: Date | string;
  slaDays: number | null | undefined;
  now?: Date;
}): boolean {
  if (input.status !== "active") return false;
  return daysInStage(input.enteredAt, input.now) >= effectiveSlaDays(input.slaDays);
}
