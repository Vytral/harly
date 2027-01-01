"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Search, SlidersHorizontal } from "lucide-react";

import { isOverlayOpen } from "@/components/dashboard/shortcuts/useShortcut";
import { useListShortcuts } from "@/components/dashboard/shortcuts/useListShortcuts";
import { isTypingTarget } from "@/components/dashboard/shortcuts/matcher";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { EMPTY_SELECTION, selectionReducer, type SelectionAction } from "@/components/ui/selection";
import { Skeleton } from "@/components/ui/skeleton";
import { useFocusAfterDialogs } from "@/components/ui/use-focus-after-dialogs";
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
          if (event.key === "Enter" && !event.nativeEvent.isComposing) onSubmit?.();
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
        // A combobox takes no name from its content.
        aria-label={`${label}: ${display}`}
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
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 text-[13px] leading-[18px] font-medium outline-none transition-colors",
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

/** Not for controls in the row, nor for what they render through a portal. */
function activateRow(event: React.MouseEvent<HTMLElement>, activate: () => void) {
  const target = event.target as Element;
  if (!event.currentTarget.contains(target) || target.closest(ROW_CONTROL_SELECTOR)) return;
  activate();
}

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
      onClick={onActivate ? (event) => activateRow(event, onActivate) : undefined}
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
export type SelectAllMatching = {
  /** Records matching the filter, loaded or not. */
  total: number;
  /** The count stopped at `total`: shown as "1,000+". */
  capped?: boolean;
  active: boolean;
  onSelect: () => void;
};

export function BulkActionBar({
  count,
  onClear,
  selectAll,
  children,
}: {
  count: number;
  onClear: () => void;
  selectAll?: SelectAllMatching;
  children: ReactNode;
}) {
  const t = useTranslations("ui.dataTable");
  const locale = useLocale();
  const totalLabel = selectAll
    ? `${new Intl.NumberFormat(locale).format(selectAll.total)}${selectAll.capped ? "+" : ""}`
    : "";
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
  // Where focus was before it entered the bar, which goes away with the selection.
  const cameFrom = useRef<HTMLElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (count > 0 || !mounted) return;
    const active = document.activeElement;
    if (active === document.body || bar.current?.contains(active)) {
      if (cameFrom.current?.isConnected) cameFrom.current.focus();
    }
  }, [count, mounted]);
  if (!mounted) return null;
  const open = count > 0;
  return (
    <>
    {/* On a phone the bar is tall: leave room to scroll the last row above it. */}
    <div aria-hidden data-shell-chrome className="h-48 sm:hidden" />
    <div
      data-shell-chrome
      className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--tabbar-offset,0px)+0.75rem)] z-40 flex justify-center px-4 sm:bottom-[calc(var(--tabbar-offset,0px)+1.5rem)]"
    >
      <div
        ref={bar}
        role="toolbar"
        aria-label={t("bulkActions")}
        data-state={open ? "open" : "closed"}
        onFocus={(event) => {
          const from = event.relatedTarget;
          if (from instanceof HTMLElement && !event.currentTarget.contains(from) && !from.closest("[role='dialog'], [role='alertdialog'], [role='menu']")) {
            cameFrom.current = from;
          }
        }}
        className={cn(
          "pointer-events-auto flex max-h-[40dvh] max-w-full flex-wrap items-center gap-1 overflow-y-auto rounded-[22px] bg-near-ink py-1.5 pr-2 pl-4 text-pure-snow shadow-[var(--shadow-float)] ease-out motion-reduce:animate-none",
          open
            ? "animate-in fade-in slide-in-from-bottom-2 duration-200"
            : "pointer-events-none animate-out fade-out slide-out-to-bottom-2 fill-mode-forwards duration-[140ms] motion-reduce:invisible",
        )}
      >
        <span className="mr-1 text-small font-medium tabular-nums" aria-live="polite">
          {selectAll?.active
            ? t("allMatchingSelected", { total: totalLabel })
            : t("selectedCount", { count: shownCount })}
        </span>
        {selectAll && !selectAll.active && selectAll.total > shownCount ? (
          <BulkAction onClick={selectAll.onSelect} className="underline underline-offset-4">
            {t("selectAllMatching", { total: totalLabel })}
          </BulkAction>
        ) : null}
        {children}
        <BulkAction onClick={onClear} aria-label={t("clearSelection")}>
          {t("clear")}
        </BulkAction>
      </div>
    </div>
    </>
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

/* ── Selection ───────────────────────────────────────────────────────────── */

export type Selection = {
  selected: ReadonlySet<string>;
  /** Loaded rows selected, or `total` once "select all matching" is on. */
  count: number;
  isSelected(id: string): boolean;
  /** `range` extends from the last toggled row (shift-click). */
  toggle(id: string, opts?: { range?: boolean }): void;
  /** Visible rows only. */
  toggleAll(): void;
  clear(): void;
  /** Send the filter instead of ids to the server while this is true. */
  allMatching: boolean;
  selectAllMatching(): void;
  /** Exactly these rows, which may have been loaded since the last render. */
  select(ids: readonly string[]): void;
  /** Ready for `BulkActionBar`; undefined unless `total` was given. */
  selectAll: SelectAllMatching | undefined;
};

/**
 * Selection over the loaded rows. Appending rows ("load more") keeps it, rows
 * that leave are forgotten, and a new `resetKey` (the serialized filter)
 * empties it.
 */
export function useSelection(
  ids: readonly string[],
  { total, totalCapped, resetKey = "" }: { total?: number; totalCapped?: boolean; resetKey?: string } = {},
): Selection {
  const [state, setState] = useState(EMPTY_SELECTION);
  const signature = JSON.stringify(ids);
  const [seen, setSeen] = useState({ signature, resetKey });
  if (seen.signature !== signature || seen.resetKey !== resetKey) {
    setSeen({ signature, resetKey });
    setState(seen.resetKey !== resetKey ? EMPTY_SELECTION : selectionReducer(state, { type: "sync" }, ids));
  }

  const dispatch = (action: SelectionAction) => setState((current) => selectionReducer(current, action, ids));
  const selected: ReadonlySet<string> = state.allMatching ? new Set(ids) : state.selected;
  const selectAllMatching = () => dispatch({ type: "allMatching" });

  return {
    selected,
    count: state.allMatching ? (total ?? selected.size) : selected.size,
    isSelected: (id) => selected.has(id),
    toggle: (id, opts) => dispatch({ type: "toggle", id, range: opts?.range }),
    toggleAll: () => dispatch({ type: "toggleAll" }),
    clear: () => dispatch({ type: "clear" }),
    allMatching: state.allMatching,
    selectAllMatching,
    select: (next) => dispatch({ type: "select", ids: next }),
    selectAll:
      total === undefined
        ? undefined
        : { total, capped: totalCapped, active: state.allMatching, onSelect: selectAllMatching },
  };
}

/* ── One layout at a time ────────────────────────────────────────────────── */

/** Tailwind's `max-sm`, the width under which `renderMobileRow` replaces the table. */
const PHONE = "(width < 40rem)";

function watchWidth(onChange: () => void) {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Whether this is a phone; unknown while rendering on the server, where both
 * layouts are sent and CSS shows one. The other is then dropped, so a long list
 * is not in the document twice.
 */
const useIsPhone = () =>
  useSyncExternalStore<boolean | null>(
    watchWidth,
    () => window.matchMedia(PHONE).matches,
    () => null,
  );

/* ── Declarative table ───────────────────────────────────────────────────── */

export type Column<Row> = {
  id: string;
  header: ReactNode;
  cell(row: Row): ReactNode;
  /** Hidden below that breakpoint. */
  priority?: keyof typeof columnPriority;
  sortKey?: string;
  align?: "start" | "end";
};

export type Sort = { key: string; dir: "asc" | "desc" };

export type DataTableProps<Row> = {
  /** Accessible table name. */
  label: string;
  rows: readonly Row[];
  rowId(row: Row): string;
  /** Names the row in its checkbox: "Select Amara Okafor". */
  rowLabel(row: Row): string;
  /** A real link around the first column. */
  rowHref?(row: Row): Route;
  /** A click anywhere on the row that is not on a control (mouse only). */
  onRowClick?(row: Row): void;
  columns: Column<Row>[];
  selection?: Selection;
  sort?: Sort;
  onSortChange?(next: Sort): void;
  /** An `EmptyState`. */
  empty: ReactNode;
  loading?: boolean;
  pagination?: ReactNode;
  /** Keyset paging: appends rows, with "Back to top". */
  loadMore?: { hasMore: boolean; loading?: boolean; onLoadMore(): void };
  /** List layout under 640 px instead of a sideways-scrolling table. */
  renderMobileRow?(row: Row): ReactNode;
  /** j, k, o, x and Escape. Turn off for a second table on the same page. */
  keyboard?: boolean;
};

export function DataTable<Row>({
  label,
  rows,
  rowId,
  rowLabel,
  rowHref,
  onRowClick,
  columns,
  selection,
  sort,
  onSortChange,
  empty,
  loading = false,
  pagination,
  loadMore,
  renderMobileRow,
  keyboard = true,
}: DataTableProps<Row>) {
  const t = useTranslations("ui.dataTable");
  const root = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(-1);
  useFocusAfterDialogs(root);
  const phone = useIsPhone();
  const showTable = !renderMobileRow || phone !== true;
  const showList = renderMobileRow !== undefined && phone !== false;

  // "Load more" leaves with the last page; the keyboard stays at the end of the list.
  const backToTop = useRef<HTMLButtonElement>(null);
  const askedForMore = useRef(false);
  const hasMore = loadMore?.hasMore ?? false;
  useEffect(() => {
    if (hasMore || !askedForMore.current) return;
    askedForMore.current = false;
    if (document.activeElement === document.body) backToTop.current?.focus({ preventScroll: true });
  }, [hasMore]);

  /** The row as laid out at this width: the table or the mobile list. */
  const rowElement = useCallback((position: number) => {
    const candidates = root.current?.querySelectorAll<HTMLElement>(`[data-row-index="${position}"]`);
    return Array.from(candidates ?? []).find((element) => element.getClientRects().length > 0);
  }, []);

  useListShortcuts({
    enabled: keyboard && !loading,
    count: rows.length,
    index: Math.min(index, rows.length - 1),
    setIndex: (position) => {
      setIndex(position);
      const row = rowElement(position);
      (row?.querySelector<HTMLElement>("a[href]") ?? row?.querySelector<HTMLElement>("input, button") ?? row)?.focus();
    },
    onOpen: (position) => rowElement(position)?.querySelector<HTMLElement>("a[href]")?.click(),
    onToggle: selection
      ? (position) => {
          const row = rows[position];
          if (row) selection.toggle(rowId(row));
        }
      : undefined,
  });

  const hasSelection = keyboard && (selection?.selected.size ?? 0) > 0;
  const clear = useRef(selection?.clear);
  useEffect(() => {
    clear.current = selection?.clear;
  });
  useEffect(() => {
    if (!hasSelection) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (isOverlayOpen() || isTypingTarget(event.target)) return;
      clear.current?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [hasSelection]);

  if (!loading && rows.length === 0) return <>{empty}</>;

  const allSelected = selection ? rows.every((row) => selection.isSelected(rowId(row))) : false;
  const someSelected = selection ? rows.some((row) => selection.isSelected(rowId(row))) : false;

  return (
    <div
      ref={root}
      aria-busy={loading || undefined}
      // x and o act on the row you are on, never on one you left.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIndex(-1);
      }}
    >
      {loading && rows.length === 0 ? (
        <div role="status" className="space-y-2 px-4 py-3">
          <span className="sr-only">{t("loading", { label })}</span>
          {Array.from({ length: 5 }, (_, position) => (
            <Skeleton key={position} className="h-12 w-full" />
          ))}
        </div>
      ) : (
        <>
          {/* `relative` keeps screen-reader-only header text inside the scroll box. */}
          {showTable ? (
          <div className={cn("relative overflow-x-auto", renderMobileRow && "max-sm:hidden")}>
            {/* With a phone layout the table never shows under 640 px, so it needs no minimum: the card is narrower than that just above it. */}
            <table aria-label={label} className={cn(dataTable, renderMobileRow && "min-w-0")}>
              <thead>
                <tr>
                  {selection ? (
                    <th scope="col" className={cn(dataTh, "w-12")}>
                      <SelectionCheckbox
                        label={t("selectAllRows")}
                        checked={allSelected}
                        indeterminate={someSelected && !allSelected}
                        onToggle={() => selection.toggleAll()}
                      />
                    </th>
                  ) : null}
                  {columns.map((column) => {
                    const key = column.sortKey;
                    const active = key !== undefined && sort?.key === key;
                    const Arrow = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
                    return (
                      <th
                        key={column.id}
                        scope="col"
                        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                        className={cn(
                          dataTh,
                          column.align === "end" && "text-end",
                          column.priority && columnPriority[column.priority],
                        )}
                      >
                        {key !== undefined && onSortChange ? (
                          <button
                            type="button"
                            onClick={() => onSortChange({ key, dir: active && sort.dir === "asc" ? "desc" : "asc" })}
                            className="-mx-1 inline-flex min-h-6 items-center gap-1 rounded px-1 outline-none hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink"
                          >
                            {column.header}
                            <Arrow aria-hidden className="size-3.5" />
                          </button>
                        ) : (
                          column.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, position) => {
                  const id = rowId(row);
                  const href = rowHref?.(row);
                  const selected = selection?.isSelected(id) ?? false;
                  return (
                    <tr
                      key={id}
                      data-row-index={position}
                      data-state={selected ? "selected" : undefined}
                      tabIndex={-1}
                      onFocus={() => setIndex(position)}
                      onClick={onRowClick ? (event) => activateRow(event, () => onRowClick(row)) : undefined}
                      className={cn(dataTr, "outline-none focus-visible:bg-row-wash", onRowClick && "cursor-pointer")}
                    >
                      {selection ? (
                        <td className={cn(dataTd, "w-12")}>
                          <SelectionCheckbox
                            label={t("selectRow", { name: rowLabel(row) })}
                            checked={selected}
                            onToggle={(range) => selection.toggle(id, { range })}
                          />
                        </td>
                      ) : null}
                      {columns.map((column, columnIndex) => (
                        <td
                          key={column.id}
                          className={cn(
                            dataTd,
                            column.align === "end" && "text-end",
                            column.priority && columnPriority[column.priority],
                          )}
                        >
                          {columnIndex === 0 && href ? (
                            <Link
                              href={href}
                              className="inline-flex min-h-6 items-center rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
                            >
                              {column.cell(row)}
                            </Link>
                          ) : (
                            column.cell(row)
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          ) : null}
          {showList && selection ? (
            <label className="flex min-h-10 items-center gap-3 border-b border-hairline px-4 text-small text-soft-ink sm:hidden">
              <SelectionCheckbox
                label={t("selectAllRows")}
                checked={allSelected}
                indeterminate={someSelected && !allSelected}
                onToggle={() => selection.toggleAll()}
                bare
              />
              {t("selectAllRows")}
            </label>
          ) : null}
          {showList ? (
            <ul aria-label={label} className="divide-y divide-hairline sm:hidden">
              {rows.map((row, position) => {
                const id = rowId(row);
                const href = rowHref?.(row);
                return (
                  <li
                    key={id}
                    data-row-index={position}
                    tabIndex={-1}
                    onFocus={() => setIndex(position)}
                    onClick={onRowClick ? (event) => activateRow(event, () => onRowClick(row)) : undefined}
                    className={cn(
                      "flex items-start gap-3 px-4 py-3",
                      onRowClick && "cursor-pointer",
                      selection?.isSelected(id) && "bg-lime-wash",
                    )}
                  >
                    {selection ? (
                      <SelectionCheckbox
                        label={t("selectRow", { name: rowLabel(row) })}
                        checked={selection.isSelected(id)}
                        onToggle={(range) => selection.toggle(id, { range })}
                      />
                    ) : null}
                    <div className="min-w-0 flex-1 break-words">
                      {href ? (
                        <Link href={href} className="block rounded outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                          {renderMobileRow(row)}
                        </Link>
                      ) : (
                        renderMobileRow(row)
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
      {loadMore && rows.length > 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-2 border-t border-hairline px-4 py-3">
          <p role="status" className="sr-only">
            {t("rowsShown", { count: rows.length })}
          </p>
          {loadMore.hasMore ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              // Stays focusable while loading so keyboard users keep their place.
              aria-disabled={loadMore.loading || undefined}
              onClick={() => {
                if (loadMore.loading) return;
                askedForMore.current = true;
                loadMore.onLoadMore();
              }}
            >
              {loadMore.loading ? t("loadingMore") : t("loadMore")}
            </Button>
          ) : null}
          <Button
            ref={backToTop}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => root.current?.scrollIntoView({ block: "start" })}
          >
            {t("backToTop")}
          </Button>
        </div>
      ) : null}
      {pagination}
    </div>
  );
}

/** 16 px box inside a 24 px hit area. */
function SelectionCheckbox({
  label,
  checked,
  indeterminate = false,
  onToggle,
  bare = false,
}: {
  label: string;
  checked: boolean;
  indeterminate?: boolean;
  onToggle: (range: boolean) => void;
  /** Inside a caller's own <label>. */
  bare?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  const Target = bare ? "span" : "label";
  return (
    <Target className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center">
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        checked={checked}
        // The click carries the shift key; change events do not.
        onClick={(event) => onToggle(event.shiftKey)}
        onChange={() => {}}
        className="size-4 cursor-pointer accent-[var(--near-ink)]"
      />
    </Target>
  );
}
