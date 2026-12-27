"use client";

import { useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { groupSlots } from "./slot-format";

/**
 * Free times by day in the viewer's zone. Native radio groups for the day, and
 * radios (one time) or checkboxes (several) for the times, so arrows, Space and
 * a screen reader work without anything of our own.
 */

const option =
  "relative flex min-h-11 cursor-pointer items-center justify-center rounded-[var(--radius-btn)] border border-hairline bg-card px-2 py-1.5 text-center text-sm text-near-ink has-checked:border-near-ink has-checked:bg-near-ink has-checked:text-pure-snow has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2";

export function DaySlots({
  slots,
  timeZone,
  selected,
  onToggle,
  multiple = false,
  full = false,
}: {
  slots: readonly string[];
  timeZone: string;
  selected: readonly string[];
  onToggle: (iso: string) => void;
  multiple?: boolean;
  /** No more may be picked. */
  full?: boolean;
}) {
  const t = useTranslations("features.scheduling.dialog");
  const locale = useLocale();
  const id = useId();
  const [dayKey, setDayKey] = useState<string>();
  const days = groupSlots(slots, timeZone, locale);
  const day =
    days.find((entry) => entry.key === dayKey) ??
    days.find((entry) => entry.times.some((time) => selected.includes(time.iso))) ??
    days[0];
  if (!day) return null;
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-medium text-near-ink">{t("day")}</legend>
        <div className="flex gap-2 overflow-x-auto p-1">
          {days.map((entry) => (
            <label key={entry.key} className={`${option} min-w-20 shrink-0 flex-col`}>
              <input
                type="radio"
                name={`${id}-day`}
                className="sr-only"
                checked={entry.key === day.key}
                onChange={() => setDayKey(entry.key)}
                aria-label={entry.long}
              />
              <span aria-hidden className="text-xs">{entry.weekday}</span>
              <span aria-hidden className="font-medium tabular-nums">{entry.date}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-medium text-near-ink">{t("timesOn", { date: day.long })}</legend>
        {day.offsetChanges ? <p className="mb-2 text-sm text-soft-ink">{t("clockChange")}</p> : null}
        <div className="grid max-h-48 grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-5">
          {day.times.map((entry) => (
            <label key={entry.iso} className={`${option} tabular-nums`}>
              <input
                type={multiple ? "checkbox" : "radio"}
                name={`${id}-time`}
                className="sr-only"
                checked={selected.includes(entry.iso)}
                disabled={full && !selected.includes(entry.iso)}
                onChange={() => onToggle(entry.iso)}
              />
              {entry.label}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
