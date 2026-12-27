"use client";

import { useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { groupSlots, timeZoneOptions } from "./slot-format";

/**
 * Pick a day, then a time, then confirm. Days and times are native radio
 * groups, so arrows move between them and a screen reader announces them as
 * such. Nothing is booked until the confirm button is pressed.
 */

const option =
  "relative flex min-h-11 cursor-pointer items-center justify-center rounded-[var(--radius-btn)] border border-hairline bg-card-inset px-3 py-2 text-center text-sm text-near-ink has-checked:border-near-ink has-checked:bg-near-ink has-checked:text-pure-snow has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2";

export function SlotPicker({
  slots,
  timeZone,
  onTimeZoneChange,
  onConfirm,
  pending = false,
}: {
  /** ISO instants. */
  slots: readonly string[];
  timeZone: string;
  onTimeZoneChange: (timeZone: string) => void;
  onConfirm: (startsAt: string) => void;
  pending?: boolean;
}) {
  const t = useTranslations("features.scheduling.public");
  const locale = useLocale();
  const id = useId();
  const [dayKey, setDayKey] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  const days = groupSlots(slots, timeZone, locale);
  const day = days.find((entry) => entry.key === dayKey) ?? days[0];
  // A time that is gone (taken, or another zone's other day) is no longer chosen.
  const time = day?.times.find((entry) => entry.iso === chosen);

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <label htmlFor={`${id}-zone`} className="block text-sm font-medium text-near-ink">
          {t("timeZone")}
        </label>
        <select
          id={`${id}-zone`}
          value={timeZone}
          onChange={(event) => onTimeZoneChange(event.target.value)}
          className="h-11 w-full min-w-0 rounded-[var(--radius-btn)] border border-hairline bg-card px-3 text-base text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
        >
          {timeZoneOptions(timeZone).map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </div>

      <p role="status" className="text-sm text-soft-ink">
        {t("timesAvailable", { count: slots.length })}
      </p>

      {day ? (
        <>
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-2 text-sm font-medium text-near-ink">{t("day")}</legend>
            <div className="flex gap-2 overflow-x-auto p-1">
              {days.map((entry) => (
                <label key={entry.key} className={`${option} min-w-20 shrink-0 flex-col`}>
                  <input
                    type="radio"
                    name={`${id}-day`}
                    className="sr-only"
                    checked={entry.key === day.key}
                    onChange={() => {
                      setDayKey(entry.key);
                      setChosen(undefined);
                    }}
                    aria-label={entry.long}
                  />
                  <span aria-hidden className="text-xs">{entry.weekday}</span>
                  <span aria-hidden className="font-medium tabular-nums">{entry.date}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium text-near-ink">
              {t("timesOn", { date: day.long })}
            </legend>
            {day.offsetChanges ? <p className="mb-2 text-sm text-soft-ink">{t("clockChange")}</p> : null}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {day.times.map((entry) => (
                <label key={entry.iso} className={`${option} tabular-nums`}>
                  <input
                    type="radio"
                    name={`${id}-time`}
                    className="sr-only"
                    checked={entry.iso === time?.iso}
                    onChange={() => setChosen(entry.iso)}
                  />
                  {entry.label}
                </label>
              ))}
            </div>
          </fieldset>

          <Button
            size="lg"
            className="h-auto min-h-11 w-full whitespace-normal py-2"
            disabled={!time || pending}
            onClick={() => time && onConfirm(time.iso)}
          >
            {pending
              ? t("booking")
              : time
                ? t("confirm", { date: day.long, time: time.label, zone: timeZone.replaceAll("_", " ") })
                : t("chooseTime")}
          </Button>
        </>
      ) : null}
    </div>
  );
}
