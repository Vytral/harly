"use client";

import type { WeeklyAvailability } from "@harly/db";
import { CopyIcon, PlusIcon, XIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TimeSelect } from "@/components/ui/time-select";

import { dayProblem, MAX_RANGES_PER_DAY, WEEKDAYS, type Weekday } from "./availability-shared";

export function weekdayName(day: Weekday, locale: string): string {
  // 1 January 2024 was a Monday.
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day))),
  );
}

/** A select shows midnight as 00:00; hours store it as 24:00 when it ends a range. */
export const shownEnd = (end: string) => (end === "24:00" ? "00:00" : end);
export const storedEnd = (end: string) => (end === "00:00" ? "24:00" : end);

/** The range suggested after the last one, or a working day. */
function nextRange(ranges: WeeklyAvailability[Weekday]) {
  const last = ranges[ranges.length - 1];
  if (!last) return { start: "09:00", end: "17:00" };
  const from = Math.min(Number(last.end.slice(0, 2)) + 1, 23);
  const hour = (value: number) => `${String(value).padStart(2, "0")}:00`;
  return { start: hour(from), end: from === 23 ? "24:00" : hour(from + 1) };
}

export function WeeklyHoursEditor({
  value,
  onChange,
}: {
  value: WeeklyAvailability;
  onChange(next: WeeklyAvailability): void;
}) {
  const t = useTranslations("features.scheduling.availability.weekly");
  const locale = useLocale();
  const set = (day: Weekday, ranges: WeeklyAvailability[Weekday]) =>
    onChange({ ...value, [day]: ranges });
  const copy = (from: Weekday, to: readonly Weekday[]) =>
    onChange({
      ...value,
      ...Object.fromEntries(to.map((day) => [day, value[from].map((range) => ({ ...range }))])),
    });

  return (
    <ul className="divide-y divide-hairline rounded-[var(--radius-inner)] border border-hairline">
      {WEEKDAYS.map((day) => {
        const ranges = value[day];
        const name = weekdayName(day, locale);
        const problem = dayProblem(ranges);
        const id = `hours-${day}`;
        return (
          <li
            key={day}
            className="grid grid-cols-[1fr_auto] items-start gap-2 p-3 sm:grid-cols-[9rem_1fr_auto]"
          >
            <label className="flex h-9 items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={ranges.length > 0}
                onCheckedChange={(checked) => set(day, checked === true ? [nextRange([])] : [])}
              />
              <span className="first-letter:uppercase">{name}</span>
            </label>
            {/* Under the day name and its buttons on a narrow screen. */}
            <div
              className="order-last col-span-2 min-w-0 space-y-2 sm:order-none sm:col-span-1"
              role="group"
              aria-label={name}
            >
              {ranges.length === 0 ? (
                <p className="flex h-9 items-center text-small text-soft-ink">{t("off")}</p>
              ) : (
                ranges.map((range, index) => {
                  const update = (patch: Partial<typeof range>) =>
                    set(
                      day,
                      ranges.map((other, i) => (i === index ? { ...other, ...patch } : other)),
                    );
                  const overnight = range.end !== "24:00" && range.end < range.start;
                  return (
                    <div key={index} className="flex flex-wrap items-center gap-1 sm:gap-2">
                      <TimeSelect
                        className="min-w-0 flex-1 gap-0.5 px-1.5 sm:w-32 sm:flex-none sm:gap-2 sm:px-3"
                        value={range.start}
                        onChange={(start) => update({ start })}
                        aria-label={t("start", { day: name })}
                        aria-invalid={problem ? true : undefined}
                        aria-describedby={problem ? `${id}-problem` : undefined}
                      />
                      <span aria-hidden>–</span>
                      <TimeSelect
                        className="min-w-0 flex-1 gap-0.5 px-1.5 sm:w-32 sm:flex-none sm:gap-2 sm:px-3"
                        value={shownEnd(range.end)}
                        onChange={(end) => update({ end: storedEnd(end) })}
                        aria-label={t("end", { day: name })}
                        aria-invalid={problem ? true : undefined}
                        aria-describedby={problem ? `${id}-problem` : undefined}
                      />
                      {overnight ? (
                        <span className="text-small text-soft-ink">{t("nextDay")}</span>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t("remove", { day: name })}
                        onClick={() => set(day, ranges.filter((_, i) => i !== index))}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  );
                })
              )}
              {problem ? (
                <p id={`${id}-problem`} role="alert" className="text-small text-danger-rust">
                  {t(problem)}
                </p>
              ) : null}
            </div>
            <div className="flex gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("add", { day: name })}
                disabled={ranges.length >= MAX_RANGES_PER_DAY}
                onClick={() => set(day, [...ranges, nextRange(ranges)])}
              >
                <PlusIcon />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label={t("copy", { day: name })}>
                    <CopyIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => copy(day, WEEKDAYS.slice(0, 5))}>
                    {t("copyWeekdays")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copy(day, WEEKDAYS)}>{t("copyAll")}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {WEEKDAYS.filter((other) => other !== day).map((other) => (
                    <DropdownMenuItem key={other} onSelect={() => copy(day, [other])}>
                      <span className="first-letter:uppercase">{weekdayName(other, locale)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
