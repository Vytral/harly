"use client";

/**
 * Reports chart primitives , hand-built, dependency-free SVG.
 *
 * The app ships no charting library, and the rest of the dashboard draws its
 * own SVG, so these match the house style: responsive viewBox, colours from
 * the `--chart-*` design tokens, keyboard-reachable hit targets, and crisp
 * HTML tooltips layered over the vector.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useLocale, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { SourceLogo } from "./brand-logos";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

// ── shared helpers ──────────────────────────────────────────────────────────

/**
 * Measure a container's width so SVG charts render at true pixel dimensions
 * instead of scaling a fixed viewBox to fill the column (which magnified text
 * and strokes). Returns a ref to attach and the current width in px.
 */
function useMeasuredWidth(fallback = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Round a max up to a friendly axis ceiling so gridlines read cleanly. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  if (value <= 10) return Math.ceil(value / 2) * 2;
  return Math.ceil(value / 5) * 5;
}

// ── Trend chart , grouped bars per period bucket, with inspector ─────────────

export type TrendPoint = {
  /** Axis label ("Nov 3", "Nov"). */
  label: string;
  /** Tooltip heading, the bucket spelled out ("Nov 3 – Nov 9, 2026"). */
  sub?: string;
  value: number;
};
export type TrendSeries = {
  key: string;
  label: string;
  color: string;
  points: TrendPoint[];
};

/** About this many axis labels, whatever the number of buckets. */
const TARGET_AXIS_LABELS = 8;

/**
 * Counts per bucket as grouped bars (one bar per series), so integer counts
 * never read as a curve between days. The legend toggles a series; the
 * tooltip appears on hover or keyboard focus only.
 */
export function TrendChart({ series }: { series: TrendSeries[] }) {
  const shouldReduceMotion = useReducedMotion();
  const t = useTranslations("features.reports.charts");
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const labels = series[0]?.points.map((p) => p.label) ?? [];
  const subs = series[0]?.points.map((p) => p.sub ?? p.label) ?? [];
  const [active, setActive] = useState<number | null>(null);

  const visible = series.filter((s) => !hidden.has(s.key));
  const max = niceMax(Math.max(0, ...visible.flatMap((s) => s.points.map((p) => p.value))));

  const [wrapRef, W] = useMeasuredWidth(760);
  const H = 240;
  const padL = 32;
  const padR = 12;
  const padT = 16;
  const padB = 28;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = labels.length;
  const slot = n > 0 ? innerW / n : innerW;
  const groupW = Math.max(2, slot * 0.72);
  const barGap = visible.length > 1 ? Math.min(2, groupW * 0.08) : 0;
  const barW = Math.max(1.5, (groupW - barGap * (visible.length - 1)) / Math.max(visible.length, 1));
  const slotX = (i: number) => padL + i * slot;
  const y = (v: number) => padT + innerH * (1 - v / max);
  const labelEvery = Math.max(1, Math.ceil(n / TARGET_AXIS_LABELS));

  const grid = [0, max / 2, max];
  const activeCenter = active === null ? 0 : slotX(active) + slot / 2;
  // Keep the tooltip inside the card at the first/last bucket.
  const tipShift =
    active === null || active <= 0 ? "translate-x-0" : active >= n - 1 ? "-translate-x-full" : "-translate-x-1/2";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("legend")}>
        {series.map((s) => {
          const off = hidden.has(s.key);
          return (
            <button
              key={s.key}
              type="button"
              onClick={() =>
                setHidden((cur) => {
                  const next = new Set(cur);
                  if (next.has(s.key)) next.delete(s.key);
                  else if (next.size < series.length - 1) next.add(s.key);
                  return next;
                })
              }
              aria-pressed={!off}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                off ? "text-soft-ink" : "text-near-ink hover:bg-soft-kraft",
              )}
            >
              <span
                className="size-2.5 rounded-sm transition"
                style={{ backgroundColor: off ? "var(--soft-ink)" : s.color, opacity: off ? 0.4 : 1 }}
              />
              {s.label}
            </button>
          );
        })}
      </div>

      <div ref={wrapRef} className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className="block w-full select-none"
          role="img"
          aria-label={t("trendLabel")}
          onMouseLeave={() => setActive(null)}
        >
          {grid.map((g) => (
            <g key={g}>
              <line
                x1={padL}
                x2={W - padR}
                y1={y(g)}
                y2={y(g)}
                stroke="var(--hairline)"
                strokeDasharray={g === 0 ? undefined : "3 6"}
              />
              <text x={padL - 8} y={y(g) + 4} textAnchor="end" className="fill-soft-ink text-micro tabular-nums">
                {Math.round(g)}
              </text>
            </g>
          ))}

          {active !== null ? (
            <rect x={slotX(active)} y={padT} width={slot} height={innerH} fill="var(--row-wash)" />
          ) : null}

          {labels.map((label, i) => {
            const groupX = slotX(i) + (slot - groupW) / 2;
            return (
              <g key={`${label}-${i}`}>
                {visible.map((s, j) => {
                  const value = s.points[i]?.value ?? 0;
                  const top = y(value);
                  const height = H - padB - top;
                  return value > 0 ? (
                    <motion.rect
                      key={s.key}
                      x={groupX + j * (barW + barGap)}
                      width={barW}
                      y={top}
                      height={height}
                      rx={Math.min(2, barW / 2)}
                      fill={s.color}
                      initial={shouldReduceMotion ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.35, ease: EASE_OUT }}
                    />
                  ) : null;
                })}
              </g>
            );
          })}

          {/* hit columns , keyboard + hover */}
          {labels.map((label, i) => (
            <rect
              key={`hit-${label}-${i}`}
              x={slotX(i)}
              y={padT}
              width={slot}
              height={innerH}
              fill="transparent"
              tabIndex={0}
              role="button"
              aria-label={t("pointLabel", {
                date: subs[i],
                values: visible
                  .map((s) => t("seriesValue", { label: s.label, value: s.points[i]?.value ?? 0 }))
                  .join(", "),
              })}
              className="cursor-pointer outline-none focus-visible:stroke-near-ink focus-visible:[stroke-width:2px]"
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            />
          ))}

          {labels.map((label, i) =>
            i % labelEvery === 0 ? (
              <text
                key={`lbl-${i}`}
                x={slotX(i) + slot / 2}
                y={H - 8}
                textAnchor="middle"
                className="fill-soft-ink text-micro"
              >
                {label}
              </text>
            ) : null,
          )}
        </svg>

        {active !== null && n > 0 ? (
          <div
            className={cn(
              "pointer-events-none absolute top-0 z-10 rounded-[var(--radius-md)] bg-pure-snow px-3 py-2 shadow-[var(--shadow-float)]",
              tipShift,
            )}
            style={{ left: `${(activeCenter / W) * 100}%` }}
          >
            <p className="mb-1 text-micro font-medium text-soft-ink">{subs[active]}</p>
            <div className="space-y-0.5">
              {visible.map((s) => (
                <div key={s.key} className="flex items-center gap-2 text-caption">
                  <span className="size-2 rounded-sm" style={{ backgroundColor: s.color }} />
                  <span className="text-soft-ink">{s.label}</span>
                  <span className="ml-auto font-semibold tabular-nums">{s.points[active]?.value ?? 0}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── Funnel , applications that ever reached each stage kind ──────────────────
//
// `count` is the number of applications received in the range that reached
// this stage kind at least once (history or current stage). Each share is
// measured against applications received, so it is a true cumulative share
// and never a "% of the previous stage". `activeNow` shows where those
// applications sit today.

export type FunnelDatum = { name: string; count: number; pct: number | null; activeNow: number };

export function FunnelChart({ stages }: { stages: FunnelDatum[] }) {
  const shouldReduceMotion = useReducedMotion();
  const t = useTranslations("features.reports.charts");
  const locale = useLocale();
  const fmt = new Intl.NumberFormat(locale);
  const total = stages.reduce((s, st) => s + st.activeNow, 0);
  const max = Math.max(1, ...stages.map((s) => s.count));

  return (
    <ul className="space-y-3">
      {stages.map((stage, i) => (
        <motion.li
          key={stage.name}
          initial={shouldReduceMotion ? false : { opacity: 0, x: -6 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.25, ease: EASE_OUT, delay: i * 0.04 }}
          className="grid grid-cols-[minmax(64px,120px)_minmax(0,1fr)_auto] items-center gap-3 sm:gap-4"
        >
          <span className="truncate text-sm font-medium text-near-ink">{stage.name}</span>
          <span className="relative h-7 overflow-hidden rounded-lg bg-warm-paper">
            <span
              className="absolute inset-y-0 left-0 rounded-lg transition-[width] duration-300"
              style={{ width: `${Math.max((stage.count / max) * 100, stage.count > 0 ? 4 : 0)}%`, backgroundColor: "var(--chart-1)" }}
            />
          </span>
          <span className="w-20 shrink-0 text-right text-sm tabular-nums">
            <span className="font-semibold text-near-ink">{fmt.format(stage.count)}</span>
            <span className="text-soft-ink"> · {stage.pct == null ? "—" : `${stage.pct}%`}</span>
          </span>
        </motion.li>
      ))}
      <li className="flex items-center justify-between border-t border-hairline pt-2 text-xs text-soft-ink">
        <span>{t("funnelShareFooter")}</span>
        <span className="tabular-nums">{t("activeNow", { count: fmt.format(total) })}</span>
      </li>
    </ul>
  );
}

// ── Source bars , volume with hire share + conversion ────────────────────────

export type SourceDatum = {
  source: string;
  label: string;
  /** Applications received in the range from this source. */
  candidates: number;
  hires: number;
  /** Null when there were no applications, shown as a dash. */
  conversion: number | null;
};

export function SourceBars({ sources }: { sources: SourceDatum[] }) {
  const shouldReduceMotion = useReducedMotion();
  const t = useTranslations("features.reports.charts");
  const sortLabelId = useId();
  const [sort, setSort] = useState<"candidates" | "hires" | "conversion">("candidates");
  const sorted = useMemo(
    () =>
      [...sources].sort(
        (a, b) => (b[sort] ?? -1) - (a[sort] ?? -1),
      ),
    [sort, sources],
  );
  const maxC = Math.max(1, ...sources.map((s) => s.candidates));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4 text-caption text-soft-ink" aria-hidden>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ backgroundColor: "var(--chart-2)", opacity: 0.25 }} />
            {t("legendApplications")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ backgroundColor: "var(--chart-2)" }} />
            {t("legendHires")}
          </span>
        </div>
        <div className="flex items-center gap-2">
        <span id={sortLabelId} className="text-caption text-soft-ink">{t("sortByLabel")}</span>
        <div className="flex rounded-full bg-soft-kraft p-1" role="group" aria-labelledby={sortLabelId}>
          {(["candidates", "hires", "conversion"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setSort(key)}
              aria-pressed={sort === key}
              className={cn(
                "relative rounded-full px-3 py-1 text-caption font-medium transition-colors active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                sort === key ? "text-near-ink" : "text-soft-ink hover:text-near-ink",
              )}
            >
              {sort === key ? (
                <motion.span
                  layoutId="source-sort-pill"
                  className="absolute inset-0 -z-10 rounded-full bg-pure-snow shadow-[var(--shadow-soft)]"
                  transition={{ type: "spring", stiffness: 500, damping: 35 }}
                />
              ) : null}
              {t(`sortBy.${key}`)}
            </button>
          ))}
        </div>
        </div>
      </div>

      <ul className="space-y-3">
        {sorted.map((row, i) => (
          <motion.li
            key={row.source}
            layout={!shouldReduceMotion}
            initial={shouldReduceMotion ? false : { opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT, delay: i * 0.04 }}
            className="grid grid-cols-[minmax(84px,160px)_minmax(0,1fr)_auto] items-center gap-3 sm:gap-4"
          >
            <span className="flex min-w-0 items-center gap-2">
              <SourceLogo source={row.source} className="size-4 shrink-0" />
              <span className="truncate text-sm font-medium text-near-ink">{row.label}</span>
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="flex items-baseline justify-between text-[11px] tabular-nums text-soft-ink">
                <span>{t("applicationsCount", { count: row.candidates })}</span>
                <span>{t("hiredTotal", { count: row.hires })}</span>
              </span>
              <span className="relative h-5 overflow-hidden rounded-lg bg-card-inset">
                <span
                  className="absolute inset-y-0 left-0 rounded-lg transition-[width] duration-300"
                  style={{ width: `${Math.max((row.candidates / maxC) * 100, 4)}%`, backgroundColor: "var(--chart-2)", opacity: 0.25 }}
                />
                <span
                  className="absolute inset-y-0 left-0 rounded-lg transition-[width] duration-300"
                  style={{ width: `${Math.max((row.hires / maxC) * 100, row.hires > 0 ? 3 : 0)}%`, backgroundColor: "var(--chart-2)" }}
                />
              </span>
            </span>
            <span className="w-12 text-right text-sm font-semibold tabular-nums text-near-ink">
              {row.conversion == null ? "—" : `${row.conversion}%`}
            </span>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

// ── Histogram , vertical columns (time-to-hire) ──────────────────────────────

export function Histogram({ data, color = "var(--chart-2)" }: { data: { bucket: string; count: number }[]; color?: string }) {
  const t = useTranslations("features.reports.charts");
  const max = niceMax(Math.max(0, ...data.map((d) => d.count)));
  const total = data.reduce((s, d) => s + d.count, 0);

  if (total === 0) {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-1 text-center">
        <p className="text-sm text-soft-ink">{t("noHiresYet")}</p>
        <p className="text-xs text-soft-ink">{t("distributionEmpty")}</p>
      </div>
    );
  }

  const summary = t("distributionLabel", {
    buckets: data.map((d) => t("bucketValue", { bucket: d.bucket, count: d.count })).join("; "),
  });

  return (
    <div className="flex h-44 items-end gap-2" role="img" aria-label={summary}>
      {data.map((d) => (
        <div key={d.bucket} className="flex flex-1 flex-col items-center gap-2">
          <span className={cn("text-xs font-semibold tabular-nums", d.count > 0 ? "text-near-ink" : "text-faint-ink")}>
            {d.count}
          </span>
          <div className="flex w-full flex-1 items-end border-b border-hairline">
            <div
              className="w-full rounded-t-md transition-[height] duration-300"
              style={{ height: `${(d.count / max) * 100}%`, minHeight: d.count > 0 ? 4 : 0, backgroundColor: color }}
            />
          </div>
          <span className="text-[11px] text-soft-ink">{d.bucket}</span>
        </div>
      ))}
    </div>
  );
}
