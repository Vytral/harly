"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Search, SlidersHorizontal } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/**
 * The one data-table kit (DESIGN.md, "Tables and filters"): one white card
 * holding a filter bar, a total line and the table, plus a floating ink bar
 * for bulk actions. Presentation only; each list keeps its own data and logic.
 *
 * Tables use the class tokens below (`dataTable`, `dataTh`, `dataTr`,
 * `dataTd`) on plain `<table>` markup, `DataTableRow` when the whole row
 * opens the record, and `columnPriority` to drop secondary columns on narrow
 * screens.
 */

/** Neutral sentinel used by every `FilterChip` ("no filter applied"). */
export const FILTER_ALL = "__all__";

/**
 * The options a FilterChip lists after its own "All" item: unique, and without
 * the FILTER_ALL sentinel when the chip injects "All" itself (no `allValue`),
 * so the sentinel is never shown as a raw option.
 */
export function filterChipChoices(options: readonly string[], allValue?: string): string[] {
  return [...new Set(options)].filter((option) => allValue !== undefined || option !== FILTER_ALL);
}

/* ── Card + bars ─────────────────────────────────────────────────────────── */

export function DataTableCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn("gap-0 overflow-hidden py-0", className)}>
      {children}
    </Card>
  );
}

export function FilterBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const t = useTranslations("ui.dataTable");
  return (
    <div
      role="group"
      aria-label={t("filters")}
      className={cn(
        "relative flex flex-wrap items-center gap-2 px-4 py-3",
        // Phones: one swipeable row instead of four stacked rows of chips.
        "scrollbar-hide max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:[&>*]:shrink-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** "8 jobs": the number once, then the noun. `trailing` sits on the right (pagination). */
export function TotalLine({
  total,
  noun,
  pluralNoun,
  trailing,
}: {
  total: number;
  noun: string;
  pluralNoun: string;
  trailing?: ReactNode;
}) {
  const locale = useLocale();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-t border-hairline px-4 py-2.5 text-small text-soft-ink">
      <p aria-live="polite">
        <span className="font-medium tabular-nums text-near-ink">
          {new Intl.NumberFormat(locale).format(total)}
        </span>{" "}
        {total === 1 ? noun : pluralNoun}
      </p>
      {trailing}
    </div>
  );
}

/* ── Filter controls ─────────────────────────────────────────────────────── */

const chipBase =
  "h-8 gap-1.5 rounded-full border border-mist-border bg-card px-3 text-small font-medium shadow-none hover:bg-card-inset focus-visible:ring-near-ink/30 dark:bg-card dark:hover:bg-card-inset";

/** Round search field in the filter bar. */
export function SearchPill({
  value,
  onChange,
  onSubmit,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-full sm:w-64", className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-soft-ink"
      />
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmit?.();
        }}
        placeholder={placeholder}
        aria-label={label}
        className="h-8 rounded-full border-mist-border bg-card pl-9 text-base shadow-none sm:text-small"
      />
    </div>
  );
}

/**
 * The one filter chip: white, hairline border, label + value + chevron.
 * Active (a value other than the neutral one) gets an ink border and an ink
 * value. `allValue` marks the neutral option; when omitted an "All" item
 * (FILTER_ALL) is added. Sort uses the same chip with its default as
 * `allValue`.
 */
export function FilterChip({
  label,
  value,
  onChange,
  options,
  labelMap,
  allValue,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  labelMap?: Record<string, string>;
  /** Neutral option value. Omit to inject an "All" item (FILTER_ALL). */
  allValue?: string;
  className?: string;
}) {
  const t = useTranslations("ui.dataTable");
  const neutral = allValue ?? FILTER_ALL;
  const active = value !== neutral;
  const labelFor = (option: string) =>
    labelMap?.[option] ?? (option === FILTER_ALL ? t("all") : option);
  const display = labelFor(value);
  // With no `allValue` the chip owns the "All" item: it is injected once below,
  // so a caller that also lists FILTER_ALL never shows a raw "__all__" option
  // checked next to "All". With an `allValue` the caller's list is used as is.
  const choices = filterChipChoices(options, allValue);

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        size="sm"
        data-active={active || undefined}
        className={cn(chipBase, "w-auto", active && "border-near-ink", className)}
      >
        <span className="text-soft-ink">{label}</span>
        <span className={cn("max-w-32 truncate", active ? "text-near-ink" : "text-soft-ink")}>
          {display}
        </span>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-h-60">
        {allValue === undefined ? <SelectItem value={FILTER_ALL}>{labelFor(FILTER_ALL)}</SelectItem> : null}
        {choices.map((opt) => (
          <SelectItem key={opt} value={opt}>
            {labelFor(opt)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** On/off quick filter ("My candidates"): the filter chip's shape with a check when on. */
export function ToggleChip({
  pressed,
  onPressedChange,
  children,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 text-small font-medium outline-none transition-colors",
        "hover:bg-card-inset focus-visible:ring-2 focus-visible:ring-near-ink/30",
        pressed ? "border-near-ink text-near-ink" : "border-mist-border text-soft-ink",
      )}
    >
      {pressed ? <Check aria-hidden className="size-3.5" /> : null}
      {children}
    </button>
  );
}

/**
 * Filter-icon chip with the active-filter count. It clears the filters when
 * there are any (disabled otherwise), so it is never a dead control.
 */
export function FilterCountButton({
  count,
  onClear,
}: {
  count: number;
  onClear: () => void;
}) {
  const t = useTranslations("ui.dataTable");
  return (
    <button
      type="button"
      onClick={onClear}
      disabled={count === 0}
      aria-label={count === 0 ? t("noActiveFilters") : t("clearActiveFilters", { count })}
      title={count === 0 ? undefined : t("clearFilters")}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full border bg-card px-3 text-small font-medium outline-none transition-colors",
        "focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2 focus-visible:ring-offset-card",
        count > 0
          ? "border-near-ink text-near-ink hover:bg-card-inset"
          : "cursor-default border-mist-border text-soft-ink",
      )}
    >
      <SlidersHorizontal aria-hidden className="size-4" />
      {count > 0 ? (
        <span
          aria-hidden
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-near-ink px-1 text-micro font-semibold tabular-nums text-pure-snow"
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}

/* ── Table class tokens ──────────────────────────────────────────────────── */

/** Sentence-case 12/500 heads on the inset band; rows 56 px (64 with an avatar and a second line). */
export const dataTable = "w-full min-w-[640px] border-collapse text-left text-body";
export const dataTh =
  "h-10 whitespace-nowrap bg-card-inset px-4 text-left text-caption font-medium text-soft-ink first:pl-5 last:pr-5";
export const dataTr =
  "group/row h-14 border-t border-hairline transition-colors duration-[120ms] hover:bg-row-wash/60 data-[state=selected]:bg-lime-wash";
export const dataTd = "px-4 align-middle first:pl-5 last:pr-5";

/**
 * Column priorities for narrow screens: put the class on both the `th` and the
 * `td`. Primary columns (name, status, actions) carry none.
 */
export const columnPriority = {
  /** Hidden under 768 px. */
  md: "hidden md:table-cell",
  /** Hidden under 1024 px. */
  lg: "hidden lg:table-cell",
  /** Hidden under 1280 px. */
  xl: "hidden xl:table-cell",
} as const;

const ROW_CONTROL_SELECTOR = "a, button, input, select, textarea, label, [role='menuitem']";

/**
 * A row whose whole surface opens the record (mouse only: give the row a real
 * link for keyboard and screen-reader users). Clicks on controls inside the
 * row, and on dialogs or menus a control renders through a portal, are ignored.
 */
export function DataTableRow({
  onActivate,
  selected,
  className,
  children,
}: {
  onActivate?: () => void;
  selected?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <tr
      data-state={selected ? "selected" : undefined}
      onClick={
        onActivate
          ? (event) => {
              const target = event.target as Element;
              if (!event.currentTarget.contains(target)) return;
              if (target.closest(ROW_CONTROL_SELECTOR)) return;
              onActivate();
            }
          : undefined
      }
      className={cn(dataTr, onActivate && "cursor-pointer", className)}
    >
      {children}
    </tr>
  );
}

/* ── Floating bulk bar ───────────────────────────────────────────────────── */

/**
 * Sticky bottom toolbar, an ink pill that floats over the page while rows are
 * selected. Children are its actions; use `BulkAction` for consistent styling.
 */
export function BulkActionBar({
  count,
  onClear,
  children,
}: {
  count: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("ui.dataTable");
  // Keep the bar mounted for the 140ms exit, showing the last real count.
  const [mounted, setMounted] = useState(count > 0);
  const [shownCount, setShownCount] = useState(count);
  if (count > 0 && !mounted) setMounted(true);
  if (count > 0 && count !== shownCount) setShownCount(count);
  useEffect(() => {
    if (count > 0 || !mounted) return;
    const timer = setTimeout(() => setMounted(false), 140);
    return () => clearTimeout(timer);
  }, [count, mounted]);
  if (!mounted) return null;
  const open = count > 0;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={t("bulkActions")}
        data-state={open ? "open" : "closed"}
        className={cn(
          "pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-full bg-near-ink py-1.5 pr-2 pl-4 text-pure-snow shadow-[var(--shadow-float)] ease-out motion-reduce:animate-none",
          open
            ? "animate-in fade-in slide-in-from-bottom-2 duration-200"
            : "pointer-events-none animate-out fade-out slide-out-to-bottom-2 fill-mode-forwards duration-[140ms] motion-reduce:invisible",
        )}
      >
        <span className="mr-1 text-small font-medium tabular-nums" aria-live="polite">
          {t("selectedCount", { count: shownCount })}
        </span>
        {children}
        <BulkAction onClick={onClear} aria-label={t("clearSelection")}>
          {t("clear")}
        </BulkAction>
      </div>
    </div>
  );
}

export function BulkAction({
  className,
  danger,
  ...props
}: React.ComponentProps<"button"> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-small font-medium whitespace-nowrap outline-none transition-colors",
        "hover:bg-pure-snow/15 focus-visible:ring-2 focus-visible:ring-pure-snow/60 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        danger && "text-danger-rust",
        className,
      )}
      {...props}
    />
  );
}
