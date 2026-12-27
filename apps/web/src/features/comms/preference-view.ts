/**
 * What a preferences screen shows for one category: the value in force and
 * where it comes from. Pure, so the form can say it while it is being edited.
 */
import {
  NOTIFICATION_KINDS,
  type EmailMode,
  type NotificationCategory,
  type NotificationKind,
} from "./kinds";
import type { CategoryPreferences } from "./settings";

export type Source = "own" | "workspace" | "builtIn";

export const EMAIL_MODES: readonly EmailMode[] = ["now", "batch", "digest", "off"];

/** `varies`: the kinds in the category do not share a built-in rule. */
export function builtInEmail(category: NotificationCategory): EmailMode | "varies" {
  const defaults = new Set(
    Object.values<NotificationKind>(NOTIFICATION_KINDS)
      .filter((kind) => kind.category === category && !kind.emailLocked)
      .map((kind) => kind.defaultEmail),
  );
  return defaults.size === 1 ? [...defaults][0]! : "varies";
}

/** What applies to someone who has chosen nothing for the category. */
export function inherited(
  category: NotificationCategory,
  teamDefaults: CategoryPreferences,
): {
  inApp: { value: boolean; source: Exclude<Source, "own"> };
  email: { value: EmailMode | "varies"; source: Exclude<Source, "own"> };
} {
  const shared = teamDefaults[category];
  return {
    inApp:
      shared?.inApp === undefined
        ? { value: true, source: "builtIn" }
        : { value: shared.inApp, source: "workspace" },
    email:
      shared?.email === undefined
        ? { value: builtInEmail(category), source: "builtIn" }
        : { value: shared.email, source: "workspace" },
  };
}

/**
 * The email choices to list. Batches and digests need the scheduled job, so
 * they are withheld until it has run, except one already chosen.
 */
export function offeredModes(
  modes: readonly EmailMode[],
  everScheduled: boolean,
  current: EmailMode | undefined,
): EmailMode[] {
  return EMAIL_MODES.filter(
    (mode) =>
      modes.includes(mode) &&
      (everScheduled || (mode !== "batch" && mode !== "digest") || mode === current),
  );
}

/** `choices` with one field of one category set, or dropped with `undefined`. */
export function withChoice<K extends "inApp" | "email">(
  choices: CategoryPreferences,
  category: NotificationCategory,
  field: K,
  value: NonNullable<CategoryPreferences[NotificationCategory]>[K],
): CategoryPreferences {
  const entry = { ...choices[category], [field]: value };
  if (value === undefined) delete entry[field];
  const next = { ...choices, [category]: entry };
  if (Object.keys(entry).length === 0) delete next[category];
  return next;
}
