/** Operator sets shared by the condition field entries. */
import type { Operator } from "../../schema";

const PRESENCE = ["is_set", "is_empty"] as const;

export const TEXT: readonly Operator[] = [
  "eq", "ne", "contains", "starts_with", "ends_with", "in", "not_in", ...PRESENCE,
];
export const NUMBER: readonly Operator[] = ["gte", "gt", "lte", "lt", "eq", "ne", ...PRESENCE];
/** One value of a known list: stored ids and enums. */
export const CHOICE: readonly Operator[] = ["eq", "ne", "in", "not_in", ...PRESENCE];
export const LABELS: readonly Operator[] = ["includes", "match_any", ...PRESENCE];
export const DATE: readonly Operator[] = ["within_last", "before_now_by", ...PRESENCE];
export const FLAG: readonly Operator[] = ["eq"];
