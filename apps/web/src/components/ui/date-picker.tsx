"use client"

import * as React from "react"
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import { FormValueInput, useFormValueEvents } from "@/components/ui/form-value-input"
import { fieldControlClassName } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

// ---------------------------------------------------------------------------
// Pure date helpers. Values are `YYYY-MM-DD` strings (what `<input
// type="date">` produced), handled in UTC so the user's time zone never
// shifts a day. ISO dates compare correctly as strings.
// ---------------------------------------------------------------------------

/** Monday. */
export const WEEK_STARTS_ON = 1

export type DateParts = { year: number; month: number; day: number }

export type MonthCell = { iso: string; day: number; inMonth: boolean }

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  date.setUTCHours(0, 0, 0, 0)
  return date
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0")
}

function toIso(date: Date): string {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`
}

/** Parses `YYYY-MM-DD`; `month` is 0-based. Returns null for anything else, including 2025-02-30. */
export function parseIsoDate(value: string | null | undefined): DateParts | null {
  if (!value) return null
  const match = ISO_DATE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = utcDate(year, month, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return null
  }
  return { year, month, day }
}

/** `month` is 0-based; overflowing days and months roll over like `Date`. */
export function isoFromParts(year: number, month: number, day: number): string {
  return toIso(utcDate(year, month, day))
}

function isoToDate(iso: string): Date {
  const parts = parseIsoDate(iso)
  if (!parts) throw new Error(`Invalid ISO date: ${iso}`)
  return utcDate(parts.year, parts.month, parts.day)
}

export function addDays(iso: string, days: number): string {
  const date = isoToDate(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return toIso(date)
}

/** Moves by whole months and clamps the day to the target month (Jan 31 + 1 → Feb 28/29). */
export function addMonths(iso: string, months: number): string {
  const { year, month, day } = parseIsoDate(iso) ?? fail(iso)
  const lastDay = utcDate(year, month + months + 1, 0).getUTCDate()
  return isoFromParts(year, month + months, Math.min(day, lastDay))
}

function fail(iso: string): never {
  throw new Error(`Invalid ISO date: ${iso}`)
}

export function startOfWeek(iso: string, weekStartsOn = WEEK_STARTS_ON): string {
  const offset = (isoToDate(iso).getUTCDay() - weekStartsOn + 7) % 7
  return addDays(iso, -offset)
}

export function endOfWeek(iso: string, weekStartsOn = WEEK_STARTS_ON): string {
  return addDays(startOfWeek(iso, weekStartsOn), 6)
}

/** Six full weeks covering the month, so the popover never changes height. `month` is 0-based. */
export function buildMonthGrid(year: number, month: number, weekStartsOn = WEEK_STARTS_ON): MonthCell[][] {
  let cursor = startOfWeek(isoFromParts(year, month, 1), weekStartsOn)
  const weeks: MonthCell[][] = []
  for (let week = 0; week < 6; week += 1) {
    const row: MonthCell[] = []
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const parts = parseIsoDate(cursor)!
      row.push({ iso: cursor, day: parts.day, inMonth: parts.month === month && parts.year === year })
      cursor = addDays(cursor, 1)
    }
    weeks.push(row)
  }
  return weeks
}

export function isWithinRange(iso: string, min?: string, max?: string): boolean {
  if (min && iso < min) return false
  if (max && iso > max) return false
  return true
}

export function clampIso(iso: string, min?: string, max?: string): string {
  if (min && iso < min) return min
  if (max && iso > max) return max
  return iso
}

/** The user's calendar day, from their own clock. */
export function todayIso(now: Date = new Date()): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`
}

/**
 * Where keyboard focus goes from `iso` for a grid key, or null when the key
 * is not a grid key. Arrows move by day/week, Home/End to the week edges,
 * PageUp/PageDown by month (by year with Shift).
 */
export function moveFocusDate(
  iso: string,
  key: string,
  shiftKey = false,
  weekStartsOn = WEEK_STARTS_ON,
): string | null {
  switch (key) {
    case "ArrowLeft":
      return addDays(iso, -1)
    case "ArrowRight":
      return addDays(iso, 1)
    case "ArrowUp":
      return addDays(iso, -7)
    case "ArrowDown":
      return addDays(iso, 7)
    case "Home":
      return startOfWeek(iso, weekStartsOn)
    case "End":
      return endOfWeek(iso, weekStartsOn)
    case "PageUp":
      return addMonths(iso, shiftKey ? -12 : -1)
    case "PageDown":
      return addMonths(iso, shiftKey ? 12 : 1)
    default:
      return null
  }
}

/** Weekday names in grid order. 2024-01-01 was a Monday. */
export function weekdayNames(
  locale: string,
  weekStartsOn = WEEK_STARTS_ON,
): Array<{ short: string; long: string }> {
  const short = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" })
  const long = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" })
  return Array.from({ length: 7 }, (_, index) => {
    const date = utcDate(2024, 0, 1 + ((weekStartsOn - 1 + index + 7) % 7))
    return { short: short.format(date), long: long.format(date) }
  })
}

export function formatMonthYear(locale: string, year: number, month: number): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
    utcDate(year, month, 1),
  )
}

export function formatIsoDate(iso: string, locale: string, dateStyle: "medium" | "full" = "medium"): string {
  if (!parseIsoDate(iso)) return iso
  return new Intl.DateTimeFormat(locale, { dateStyle, timeZone: "UTC" }).format(isoToDate(iso))
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type DatePickerProps = {
  /** `YYYY-MM-DD` or "". Omit for an uncontrolled field (use `defaultValue`). */
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  placeholder?: string
  min?: string
  max?: string
  disabled?: boolean
  /** Hides the Clear action. The hidden input cannot enforce `required` on submit. */
  required?: boolean
  id?: string
  /** Renders a hidden input so native form posts carry the value. */
  name?: string
  className?: string
  "aria-invalid"?: React.AriaAttributes["aria-invalid"]
  "aria-label"?: string
  "aria-describedby"?: string
}

function DatePicker({
  value,
  defaultValue = "",
  onChange,
  placeholder,
  min,
  max,
  disabled,
  required,
  id,
  name,
  className,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: DatePickerProps) {
  const locale = useLocale()
  const t = useTranslations("ui.datePicker")
  const headingId = React.useId()
  const contentId = React.useId()

  const [innerValue, setInnerValue] = React.useState(defaultValue)
  const current = value !== undefined ? value : innerValue
  const selected = parseIsoDate(current) ? current : ""

  const [open, setOpen] = React.useState(false)
  const [focusDate, setFocusDate] = React.useState(() => clampIso(selected || todayIso(), min, max))
  const gridRef = React.useRef<HTMLTableElement>(null)
  const moveFocus = React.useRef(false)
  const { ref: hiddenRef, markUserChange } = useFormValueEvents(current)

  const view = parseIsoDate(focusDate) ?? parseIsoDate(todayIso())!
  const weeks = React.useMemo(() => buildMonthGrid(view.year, view.month), [view.year, view.month])
  const weekdays = React.useMemo(() => weekdayNames(locale), [locale])
  const today = todayIso()

  const firstOfMonth = isoFromParts(view.year, view.month, 1)
  const prevDisabled = Boolean(min && addDays(firstOfMonth, -1) < min)
  const nextDisabled = Boolean(max && isoFromParts(view.year, view.month + 1, 1) > max)

  React.useEffect(() => {
    if (!open || !moveFocus.current) return
    moveFocus.current = false
    gridRef.current?.querySelector<HTMLButtonElement>(`button[data-date="${focusDate}"]`)?.focus()
  }, [focusDate, open])

  function commit(next: string) {
    if (next !== current) {
      if (name) markUserChange()
      if (value === undefined) setInnerValue(next)
      onChange?.(next)
    }
    setOpen(false)
  }

  function handleOpenChange(next: boolean) {
    if (next) setFocusDate(clampIso(selected || todayIso(), min, max))
    setOpen(next)
  }

  function handleGridKeyDown(event: React.KeyboardEvent<HTMLTableElement>) {
    const next = moveFocusDate(focusDate, event.key, event.shiftKey)
    if (!next) return
    event.preventDefault()
    moveFocus.current = true
    setFocusDate(clampIso(next, min, max))
  }

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          {/* Select-only combobox whose popup is the calendar dialog (ARIA 1.2),
              so it takes `aria-invalid` and reads its text as the value. */}
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={contentId}
            id={id}
            disabled={disabled}
            aria-invalid={ariaInvalid}
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            data-slot="date-picker"
            className={cn(
              fieldControlClassName,
              "flex h-9 items-center justify-between gap-2 py-1 text-left data-[state=open]:border-near-ink",
              !selected && "text-quiet-mist",
              className,
            )}
          >
            <span className="truncate tabular-nums">
              {selected ? formatIsoDate(selected, locale) : (placeholder ?? t("placeholder"))}
            </span>
            <CalendarIcon className="size-4 shrink-0 text-soft-ink" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          id={contentId}
          align="start"
          aria-label={t("dialogLabel")}
          className="w-auto rounded-[var(--radius-card)] border-mist-border bg-pure-snow p-3 shadow-[var(--shadow-float)]"
          onOpenAutoFocus={(event) => {
            // Start on the selected (or today's) day instead of the first button.
            event.preventDefault()
            gridRef.current?.querySelector<HTMLButtonElement>("button[data-date][tabindex='0']")?.focus()
          }}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("previousMonth")}
              title={t("previousMonth")}
              disabled={prevDisabled}
              onClick={() => setFocusDate(clampIso(addMonths(focusDate, -1), min, max))}
            >
              <ChevronLeftIcon strokeWidth={1.75} />
            </Button>
            <p id={headingId} aria-live="polite" className="text-title font-medium text-near-ink">
              {formatMonthYear(locale, view.year, view.month)}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("nextMonth")}
              title={t("nextMonth")}
              disabled={nextDisabled}
              onClick={() => setFocusDate(clampIso(addMonths(focusDate, 1), min, max))}
            >
              <ChevronRightIcon strokeWidth={1.75} />
            </Button>
          </div>

          <table
            ref={gridRef}
            role="grid"
            aria-labelledby={headingId}
            onKeyDown={handleGridKeyDown}
            className="border-collapse"
          >
            <thead>
              <tr>
                {weekdays.map((weekday) => (
                  <th
                    key={weekday.long}
                    scope="col"
                    abbr={weekday.long}
                    className="h-8 w-9 text-center text-caption font-medium text-soft-ink"
                  >
                    {weekday.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]!.iso}>
                  {week.map((cell) => {
                    const isSelected = cell.iso === selected
                    const isToday = cell.iso === today
                    const enabled = isWithinRange(cell.iso, min, max)
                    return (
                      <td key={cell.iso} aria-selected={isSelected} className="p-0 text-center">
                        <button
                          type="button"
                          data-date={cell.iso}
                          tabIndex={cell.iso === focusDate ? 0 : -1}
                          disabled={!enabled}
                          aria-label={formatIsoDate(cell.iso, locale, "full")}
                          aria-current={isToday ? "date" : undefined}
                          onClick={() => commit(cell.iso)}
                          onFocus={() => setFocusDate(cell.iso)}
                          className={cn(
                            "size-9 rounded-[var(--radius-sm)] text-body tabular-nums transition-colors duration-100 ease-out outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/20",
                            cell.inMonth ? "text-near-ink" : "text-faint-ink",
                            isToday && !isSelected && "font-semibold ring-1 ring-inset ring-mist-border",
                            isSelected
                              ? "bg-near-ink font-medium text-pure-snow"
                              : "hover:bg-row-wash",
                            !enabled && "cursor-not-allowed text-quiet-mist hover:bg-transparent",
                          )}
                        >
                          {cell.day}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!isWithinRange(today, min, max)}
              onClick={() => commit(today)}
            >
              {t("today")}
            </Button>
            {!required && selected ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => commit("")}>
                {t("clear")}
              </Button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      <FormValueInput name={name} value={current} inputRef={hiddenRef} />
    </>
  )
}

export { DatePicker }
export type { DatePickerProps }
