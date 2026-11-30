/**
 * Days an active application can sit in a stage before the board card and the
 * pipeline summary both call it stuck. One constant so the two never disagree.
 * (A per-stage SLA replaces it later.)
 */
export const STALE_AFTER_DAYS = 14;
