const FAILURE_RETRY_MS = 60 * 1000;
/** A failing envelope backs off exponentially up to this ceiling. */
const FAILURE_RETRY_MAX_MS = 6 * 60 * 60 * 1000;
/** After this many consecutive failures an envelope is only retried daily. */
const FAILURE_ATTEMPTS_BEFORE_PARKING = 12;
const PARKED_RETRY_MS = 24 * 60 * 60 * 1000;

/**
 * Delay before the reconciliation cron tries an envelope again after
 * `attempts` consecutive failures: one minute, doubling up to six hours, and a
 * daily retry once it has failed twelve times in a row. A signature that can
 * never be applied therefore stops costing a provider call every minute.
 */
export function failureRetryDelayMs(attempts: number): number {
  if (attempts >= FAILURE_ATTEMPTS_BEFORE_PARKING) return PARKED_RETRY_MS;
  return Math.min(FAILURE_RETRY_MS * 2 ** Math.max(0, attempts - 1), FAILURE_RETRY_MAX_MS);
}
