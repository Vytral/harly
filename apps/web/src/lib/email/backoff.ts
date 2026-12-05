/**
 * Retry schedule for candidate email. A provider outage or a rate limit often
 * lasts for hours, so the delays grow from a minute to several hours instead of
 * spending every attempt in the first few minutes.
 */
export const RETRY_DELAYS_MINUTES = [1, 5, 30, 120, 360] as const;

/** Total claims a row may receive: the first try plus one per retry delay. */
export const MAX_DELIVERY_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1;

/**
 * Minutes to wait before the next claim after `attempts` claims have failed, or
 * null when the row has used every attempt and must end `failed`.
 */
export function retryDelayMinutes(attempts: number): number | null {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) return null;
  const index = Math.max(attempts, 1) - 1;
  return RETRY_DELAYS_MINUTES[Math.min(index, RETRY_DELAYS_MINUTES.length - 1)] ?? null;
}
