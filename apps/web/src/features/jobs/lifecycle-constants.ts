/**
 * Client-safe vocabulary of the job lifecycle. The server service lives in
 * `lifecycle.ts`; this file has no server-only imports so dialogs can use it.
 */

/** Why a job was closed. `expired` is set only by the scheduler. */
export const JOB_CLOSED_REASONS = [
  "filled",
  "cancelled",
  "on_hold",
  "expired",
  "other",
] as const;
export type JobClosedReason = (typeof JOB_CLOSED_REASONS)[number];

/** Reasons a person can pick in the close dialog. */
export const MANUAL_JOB_CLOSED_REASONS = [
  "filled",
  "cancelled",
  "on_hold",
  "other",
] as const satisfies readonly JobClosedReason[];

export function isJobClosedReason(value: unknown): value is JobClosedReason {
  return (
    typeof value === "string" &&
    (JOB_CLOSED_REASONS as readonly string[]).includes(value)
  );
}

/** What stops a job from being moved to the trash until it is resolved. */
export type JobTrashImpact = {
  activeApplications: number;
  scheduledInterviews: number;
  openOffers: number;
};

export function jobTrashImpactIsEmpty(impact: JobTrashImpact): boolean {
  return (
    impact.activeApplications === 0 &&
    impact.scheduledInterviews === 0 &&
    impact.openOffers === 0
  );
}

/** Highest number of openings a job can declare. */
export const MAX_JOB_OPENINGS = 500;
