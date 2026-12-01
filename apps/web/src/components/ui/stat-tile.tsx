import * as React from "react";
import Link from "next/link";
import type { Route } from "next";

import { IconTile } from "@/components/ui/icon-tile";
import { StatusPill } from "@/components/ui/status-pill";
import { ValueSwap } from "@/components/ui/value-swap";
import type { StatusTone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

/**
 * The one KPI tile (DESIGN.md, Components).
 *
 * - `kind="metric"` (default): a quiet label, the number, an optional hint,
 *   and optionally the metric's icon in the soft tile above the label (Reports).
 * - `kind="status"`: the label is a status chip in `tone`; with `onSelect` the
 *   tile is a filter button, with `href` a filter link for views whose filter
 *   lives in the URL (`selected` = it drives the view below). A tile whose
 *   value is zero is muted and not clickable.
 *
 * Tiles are white and sit directly on the canvas (`StatTileRow`), never inside
 * a wrapper card.
 */
export function StatTile({
  kind = "metric",
  label,
  value,
  hint,
  delta,
  tone = "neutral",
  selected,
  muted,
  onSelect,
  size = "default",
  href,
  icon,
  className,
}: {
  kind?: "metric" | "status";
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  /** Change against the previous period (metric tiles), shown on the label row. */
  delta?: React.ReactNode;
  /** Status tone for `kind="status"`. */
  tone?: StatusTone;
  selected?: boolean;
  /** Zero / inactive values read lighter so live numbers stand out. */
  muted?: boolean;
  /** Makes the tile a toggle that filters the view. Ignored while muted. */
  onSelect?: () => void;
  /** `compact`: an 18 px value and less padding, for tiles above a table on a detail page. */
  size?: "default" | "compact";
  /** Makes the tile a link that sets the view's filter. Ignored while muted. */
  href?: Route;
  /** The metric's icon, in the soft tile above the label. Metric tiles only. */
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  className?: string;
}) {
  const interactive = Boolean(onSelect || href) && !muted;
  const body = (
    <>
      {icon && kind === "metric" ? <IconTile icon={icon} className="mb-2" /> : null}
      <div className="flex min-h-5 items-center justify-between gap-2 text-caption font-medium text-soft-ink">
        {kind === "status" ? (
          // A zero count is never coloured (DESIGN.md, Density): muted tiles use the neutral chip.
          <StatusPill tone={muted ? "neutral" : tone} size="sm">
            {label}
          </StatusPill>
        ) : (
          <span className="truncate">{label}</span>
        )}
        {delta}
      </div>
      <div
        className={cn(
          "font-display tabular-nums",
          size === "compact" ? "text-heading" : "text-page",
          muted ? "text-faint-ink" : "text-near-ink",
        )}
      >
        <ValueSwap value={value} />
      </div>
      {hint ? <div className="truncate text-caption text-soft-ink">{hint}</div> : null}
    </>
  );
  const classes = cn(
    "flex min-w-0 flex-col rounded-[var(--radius-card)] bg-card px-4 text-left shadow-[var(--shadow-card)] transition-[background-color,box-shadow] duration-150",
    size === "compact" ? "gap-0.5 py-2.5" : "gap-1 py-3.5",
    selected && "shadow-[inset_0_0_0_1.5px_var(--near-ink)]",
    interactive && "cursor-pointer hover:bg-row-wash/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
    className,
  );

  if (href && interactive) {
    return (
      <Link
        href={href}
        data-slot="stat-tile"
        data-selected={selected || undefined}
        aria-current={selected ? "page" : undefined}
        className={classes}
      >
        {body}
      </Link>
    );
  }
  if (onSelect) {
    return (
      <button
        type="button"
        data-slot="stat-tile"
        data-selected={selected || undefined}
        aria-pressed={selected ?? false}
        disabled={!interactive}
        onClick={onSelect}
        className={classes}
      >
        {body}
      </button>
    );
  }
  return (
    <div data-slot="stat-tile" data-selected={selected || undefined} className={classes}>
      {body}
    </div>
  );
}

/** A row of 2–5 tiles on the canvas: two columns on phones, all in one row from lg. */
export function StatTileRow({
  label,
  className,
  children,
}: {
  /** Accessible name for the group ("Overview"). */
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  const count = React.Children.toArray(children).filter(Boolean).length;
  return (
    <section
      aria-label={label}
      className={cn(
        "grid grid-cols-2 gap-3",
        count >= 5 ? "lg:grid-cols-5" : count === 4 ? "lg:grid-cols-4" : count === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2",
        className,
      )}
    >
      {children}
    </section>
  );
}
