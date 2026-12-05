"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"

import { FormValueInput, useFormValueEvents } from "@/components/ui/form-value-input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"

// ---------------------------------------------------------------------------
// Pure time helpers. Values are 24h `HH:mm` strings (what `<input
// type="time">` produced); only the labels follow the user's locale.
// ---------------------------------------------------------------------------

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parseTime(value: string | null | undefined): { hours: number; minutes: number } | null {
  if (!value) return null
  const match = TIME.exec(value)
  if (!match) return null
  return { hours: Number(match[1]), minutes: Number(match[2]) }
}

function toTime(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`
}

/** Every `step` minutes from 00:00 up to 23:59. Steps below 1 or above a day fall back to 15. */
export function buildTimeOptions(step = 15): string[] {
  const safeStep = Number.isInteger(step) && step >= 1 && step <= 1440 ? step : 15
  const options: string[] = []
  for (let minutes = 0; minutes < 1440; minutes += safeStep) options.push(toTime(minutes))
  return options
}

/** Keeps an existing off-step value (09:07) selectable instead of silently blanking it. */
export function withCurrentValue(options: string[], value: string | null | undefined): string[] {
  if (!value || !parseTime(value) || options.includes(value)) return options
  return [...options, value].sort()
}

/** Locale label for `HH:mm`: "9:30 AM" in en-US, "09:30" in de. */
export function formatTimeLabel(value: string, locale: string): string {
  const parsed = parseTime(value)
  if (!parsed) return value
  // 24h clocks read best zero-padded (09:30); 12h clocks do not (9:30 AM).
  const { hourCycle } = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
  const hour = hourCycle === "h23" || hourCycle === "h24" ? "2-digit" : "numeric"
  return new Intl.DateTimeFormat(locale, { hour, minute: "2-digit", timeZone: "UTC" }).format(
    new Date(Date.UTC(1970, 0, 1, parsed.hours, parsed.minutes)),
  )
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type TimeSelectProps = {
  /** `HH:mm` (24h) or "". Omit for an uncontrolled field (use `defaultValue`). */
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  placeholder?: string
  disabled?: boolean
  /** Minutes between options. */
  step?: number
  id?: string
  /** Renders a hidden input so native form posts carry the value. */
  name?: string
  className?: string
  "aria-invalid"?: React.AriaAttributes["aria-invalid"]
  "aria-label"?: string
  "aria-describedby"?: string
}

function TimeSelect({
  value,
  defaultValue = "",
  onChange,
  placeholder,
  disabled,
  step = 15,
  id,
  name,
  className,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: TimeSelectProps) {
  const locale = useLocale()
  const t = useTranslations("ui.timeSelect")
  const [innerValue, setInnerValue] = React.useState(defaultValue)
  const current = value !== undefined ? value : innerValue
  const selected = parseTime(current) ? current : ""
  const { ref: hiddenRef, markUserChange } = useFormValueEvents(current)

  const options = React.useMemo(() => withCurrentValue(buildTimeOptions(step), selected), [step, selected])

  function commit(next: string) {
    if (next === current) return
    if (name) markUserChange()
    if (value === undefined) setInnerValue(next)
    onChange?.(next)
  }

  return (
    <>
      <Select value={selected} onValueChange={commit} disabled={disabled}>
        <SelectTrigger
          id={id}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          data-slot="time-select"
          className={cn("w-full tabular-nums", className)}
        >
          <SelectValue placeholder={placeholder ?? t("placeholder")} />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-72">
          {options.map((option) => (
            <SelectItem key={option} value={option} className="tabular-nums">
              {formatTimeLabel(option, locale)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormValueInput name={name} value={current} inputRef={hiddenRef} />
    </>
  )
}

export { TimeSelect }
export type { TimeSelectProps }
