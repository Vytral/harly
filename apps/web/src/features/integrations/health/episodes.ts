/**
 * When a broken integration is announced again. `reminded_count` holds the
 * notice state and `state_changed_at` when the current episode began:
 *
 * - 0 or NULL: nobody has been told; the next breakage is announced.
 * - 1: told, and it has not worked since. Never announced again.
 * - 2: told, and it has worked since `state_changed_at`.
 * - 3: told, worked for less than `QUIET_PERIOD_MS` and broke again at
 *   `state_changed_at`. Announced only if it then stays broken that long.
 *
 * So an integration that flaps faster than the quiet period is announced once,
 * and one that broke again after working for a full day is announced at once.
 * Only a successful call counts as working: a failure streak that merely expired
 * does not.
 */

export const QUIET_PERIOD_MS = 24 * 3_600_000;

export const NOTICE = { none: 0, told: 1, recovered: 2, relapsed: 3 } as const;

/** True when a broken integration in this state should be announced now. */
export function noticeIsDue(
  row: { state: string; remindedCount: number | null; stateChangedAt: Date | null },
  now: Date,
): boolean {
  if (row.state === "connected") return false;
  const notice = row.remindedCount ?? NOTICE.none;
  if (notice === NOTICE.none) return true;
  return (
    notice === NOTICE.relapsed &&
    row.stateChangedAt !== null &&
    now.getTime() - row.stateChangedAt.getTime() >= QUIET_PERIOD_MS
  );
}
