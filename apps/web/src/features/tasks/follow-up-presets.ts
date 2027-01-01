import { shiftDateKey, weekdayOfDateKey } from "@/features/scheduling/time";

export const FOLLOW_UP_PRESETS = ["tomorrow", "inThreeDays", "nextWeek"] as const;

export type FollowUpPreset = (typeof FOLLOW_UP_PRESETS)[number];

/**
 * The calendar day a preset means, counted from the owner's `today`
 * (`YYYY-MM-DD`). Next week is its Monday. Calendar arithmetic only, so a
 * clock change in between never moves the day.
 */
export function followUpPresetDate(preset: FollowUpPreset, today: string): string {
  if (preset === "tomorrow") return shiftDateKey(today, 1);
  if (preset === "inThreeDays") return shiftDateKey(today, 3);
  return shiftDateKey(today, 7 - ((weekdayOfDateKey(today) + 6) % 7));
}
