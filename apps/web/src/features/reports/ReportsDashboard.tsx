"use client";

import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useMemo, type ComponentType } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Briefcase,
  Clock,
  Download,
  Funnel,
  Hourglass,
  Info,
  LineChart,
  Target,
  TrendingUp,
  Users,
} from "lucide-react";
import { IconTile } from "@/components/ui/icon-tile";
import { motion, useReducedMotion } from "motion/react";
import { useLocale, useTranslations } from "next-intl";
import { useEnumLabels, type EnumLabels } from "@/lib/enum-labels";

import { Tile } from "@/components/dashboard/widgets/primitives";
import { FilterChip } from "@/components/ui/data-table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { toSafeCsv } from "@/lib/csv";
import { Button } from "@/components/ui/button";
import {
  FunnelChart,
  Histogram,
  SourceBars,
  TrendChart,
  type SourceDatum,
  type TrendSeries,
} from "./charts";
import type { ReportsData } from "./data";
import { DiversityPanel, type DiversityReport } from "./DiversityPanel";
import { REPORT_RANGE_DAYS } from "./ranges";
import type { TrendBucket, TrendPointData } from "./trend";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/empty-state";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/** Stable bucket ids from metrics.ts, mapped to their label keys. */
const TIME_TO_HIRE_BUCKET_KEYS: Record<string, string> = {
  "0–14d": "upTo14Days",
  "15–30d": "days15To30",
  "31–60d": "days31To60",
  "61–90d": "days61To90",
  "90d+": "over90Days",
};

type Translator = ReturnType<typeof useTranslations>;

/** Range label for the selected period, matching the server's `reportRangeLabel`. */
function formatRangeLabel(t: Translator, days: number) {
  return days === 365
    ? t("rangeLabels.lastTwelveMonths")
    : t("rangeLabels.lastDays", { count: days });
}

function formatSource(t: Translator, labels: EnumLabels, source: string) {
  if (source === "unknown") return t("unknownSource");
  return labels.applicationSource(source);
}

function formatDataAsOf(t: Translator, locale: string, generatedAt: string, timeZone: string) {
  const date = new Date(generatedAt);
  if (Number.isNaN(date.getTime())) return t("dataAsOfUnknown");
  const formatted = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);
  return t("dataAsOf", { date: formatted, timeZone });
}

/** A `YYYY-MM-DD` local day key as a UTC date, for calendar-only formatting. */
function dayDate(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Axis label and tooltip heading for a trend bucket, in the UI locale. Whole
 * months read "Nov" / "November 2026"; weeks and partial months show their
 * exact days, so the chart never claims more than the window covers.
 */
function trendBucketLabels(point: TrendPointData, bucket: TrendBucket, locale: string) {
  const from = dayDate(point.from);
  const to = dayDate(point.to);
  const utc = { timeZone: "UTC" } as const;
  const dayFmt = new Intl.DateTimeFormat(locale, { ...utc, month: "short", day: "numeric" });
  if (bucket === "day") {
    return {
      label: dayFmt.format(from),
      sub: new Intl.DateTimeFormat(locale, { ...utc, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(from),
    };
  }
  const withYear = new Intl.DateTimeFormat(locale, { ...utc, month: "short", day: "numeric", year: "numeric" });
  // Built by hand: `formatRange` spacing differs between the server's and the
  // browser's ICU, which breaks hydration.
  const range = from.getTime() === to.getTime() ? withYear.format(from) : `${dayFmt.format(from)} – ${withYear.format(to)}`;
  if (bucket === "week") {
    return { label: dayFmt.format(from), sub: range };
  }
  const lastOfMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0));
  const wholeMonth = from.getUTCDate() === 1 && to.getTime() === lastOfMonth.getTime();
  return {
    label: new Intl.DateTimeFormat(locale, { ...utc, month: "short" }).format(from),
    sub: wholeMonth
      ? new Intl.DateTimeFormat(locale, { ...utc, month: "long", year: "numeric" }).format(from)
      : range,
  };
}

function formatDays(t: Translator, value: number | null) {
  return value == null ? t("noData") : t("daysValue", { days: Math.round(value) });
}

function formatPercent(value: number | null) {
  return value == null ? "—" : `${value}%`;
}

type EmptyPanelAction = { href: Route; label: string };

function EmptyPanel({ text, action }: { text: string; action?: EmptyPanelAction }) {
  return <EmptyState variant="inline" title={text} action={action} />;
}

/** A delta badge. `null` means there is nothing to compare: show nothing. */
function DeltaBadge({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value == null) return null;
  const positive = invert ? value <= 0 : value >= 0;
  const Icon = positive ? ArrowUpRight : ArrowDownRight;
  const shown = invert ? -value : value;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
        positive ? "bg-success-olive/10 text-success-olive" : "bg-danger-rust/10 text-danger-rust",
      )}
    >
      <Icon className="size-3" />
      {shown >= 0 ? "+" : ""}
      {shown}%
    </span>
  );
}

function CardHead({
  icon,
  title,
  subtitle,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  subtitle: string;
}) {
  const t = useTranslations("features.reports.reportsDashboard");
  return (
    <div className="flex items-center gap-2.5">
      <IconTile icon={icon} />
      <h2 className="text-title font-semibold text-near-ink">{title}</h2>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t("aboutLabel", { title })}
            className="grid size-6 place-items-center rounded-full text-faint-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            <Info className="size-3.5" strokeWidth={1.8} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64">
          {subtitle}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * Data for screen readers that mirrors a chart, visually hidden. The wrapper
 * div carries sr-only: on a <table> itself Firefox paints the <caption>
 * outside the clip, on top of the chart header.
 */
function ChartTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: string[];
  rows: (string | number)[][];
}) {
  return (
    <div className="sr-only">
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          {headers.map((header) => (
            <th key={header} scope="col">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {row.map((cell, j) => (
              <td key={j}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

export function ReportsDashboard({ data, diversity = null, canViewCandidates = false, canViewJobs = false }: {
  data: ReportsData;
  /** Aggregate voluntary self-identification for the same window. */
  diversity?: DiversityReport | null;
  canViewCandidates?: boolean;
  canViewJobs?: boolean;
}) {
  const t = useTranslations("features.reports.reportsDashboard");
  const tStage = useTranslations("labels.reports.funnelStages");
  const tBucket = useTranslations("labels.reports.timeToHireBuckets");
  const labels = useEnumLabels();
  const locale = useLocale();
  const pipelineAction: EmptyPanelAction | undefined = canViewCandidates && canViewJobs
    ? { href: "/dashboard/pipeline", label: t("viewPipeline") }
    : canViewCandidates ? { href: "/dashboard/candidates", label: t("viewCandidates") } : undefined;
  const jobsAction: EmptyPanelAction | undefined = canViewJobs
    ? { href: "/dashboard/jobs", label: t("viewJobs") }
    : pipelineAction;
  const router = useRouter();
  const shouldReduceMotion = useReducedMotion();
  const { summary, comparison, range } = data;
  const rangeLabel = formatRangeLabel(t, range.days);
  const rangeLower = rangeLabel.toLowerCase();
  const previousLabel = t("stats.previousPeriod");
  const rangeOptions = REPORT_RANGE_DAYS.map((days) => ({
    value: String(days),
    label: formatRangeLabel(t, days),
  }));
  const trendHasData = data.trend.points.some((p) => p.applications > 0 || p.hires > 0);
  const offersDecided = summary.offers.accepted + summary.offers.declined;
  const hasFunnel = data.funnel.some((s) => s.count > 0);
  const hasTimeToHire = data.timeToHire.some((bucket) => bucket.count > 0);

  const trendLabels = useMemo(
    () => data.trend.points.map((point) => trendBucketLabels(point, data.trend.bucket, locale)),
    [data.trend, locale],
  );
  const trendSeries: TrendSeries[] = useMemo(
    () => [
      {
        key: "applications",
        label: t("stats.applications"),
        color: "var(--chart-1)",
        points: data.trend.points.map((p, i) => ({ ...trendLabels[i], value: p.applications })),
      },
      {
        key: "hires",
        label: t("stats.hires"),
        color: "var(--chart-2)",
        points: data.trend.points.map((p, i) => ({ ...trendLabels[i], value: p.hires })),
      },
    ],
    [data.trend.points, trendLabels, t],
  );

  const funnelStages = useMemo(
    () => data.funnel.map((stage) => ({ ...stage, name: tStage(stage.kind) })),
    [data.funnel, tStage],
  );

  const timeToHireBuckets = useMemo(
    () =>
      data.timeToHire.map((bucket) => {
        const key = TIME_TO_HIRE_BUCKET_KEYS[bucket.bucket];
        return { ...bucket, bucket: key ? tBucket(key) : bucket.bucket };
      }),
    [data.timeToHire, tBucket],
  );

  const sourceData: SourceDatum[] = useMemo(
    () =>
      data.sources.map((s) => ({
        source: s.source,
        label: formatSource(t, labels, s.source),
        candidates: s.applications,
        hires: s.hires,
        conversion: s.conversion,
      })),
    [data.sources, t, labels],
  );

  function exportReportCsv() {
    const scope = `${rangeLabel} (${data.timeZone})`;
    const rows: string[][] = [
      [t("csv.title")],
      [t("csv.range"), rangeLabel],
      [t("csv.timeZone"), data.timeZone],
      [t("csv.generatedAt"), data.generatedAt],
      [],
      [t("csv.metric"), t("csv.scope"), t("csv.value")],
      [t("csv.applicationsReceived"), scope, String(comparison.applications.current)],
      [t("csv.applicationsReceived"), t("csv.previousPeriod"), String(comparison.applications.previous)],
      [t("csv.hires"), scope, String(comparison.hires.current)],
      [t("csv.hires"), t("csv.previousPeriod"), String(comparison.hires.previous)],
      [t("csv.avgTimeToHireDays"), scope, data.timeToHireStats.measured > 0 ? String(comparison.avgTimeToHireDays.current) : ""],
      [t("csv.medianTimeToHireDays"), scope, data.timeToHireStats.medianDays == null ? "" : String(data.timeToHireStats.medianDays)],
      [t("csv.offerAcceptance"), scope, summary.offerAcceptRate == null ? "" : String(summary.offerAcceptRate)],
      [t("csv.offersAccepted"), scope, String(summary.offers.accepted)],
      [t("csv.offersDeclined"), scope, String(summary.offers.declined)],
      [t("csv.openRoles"), t("csv.current"), String(summary.openRoles)],
      [t("csv.candidatesTracked"), t("csv.allTime"), String(summary.totalCandidates)],
      [],
      [t("csv.funnelStage"), t("csv.reachedScope", { scope }), t("csv.shareOfApplications"), t("csv.activeNow")],
      ...funnelStages.map((stage) => [
        stage.name,
        String(stage.count),
        stage.pct == null ? "" : String(stage.pct),
        String(stage.activeNow),
      ]),
      [],
      [t("csv.timeToHireDays"), t("csv.hiresScope", { scope })],
      ...timeToHireBuckets.map((bucket) => [bucket.bucket, String(bucket.count)]),
      [],
      [t("csv.source"), t("csv.applicationsScope", { scope }), t("csv.hiresScope", { scope }), t("csv.conversion")],
      ...data.sources.map((source) => [
        formatSource(t, labels, source.source),
        String(source.applications),
        String(source.hires),
        source.conversion == null ? "" : String(source.conversion),
      ]),
      [],
      [t("csv.applicationsByMonth"), t("csv.lastTwelveMonthsZoneLocal"), t("csv.count")],
      ...data.applicationsByMonth.map((point) => [t("csv.applications"), point.month, String(point.count)]),
      [],
      [t("csv.hiresByMonth"), t("csv.lastTwelveMonthsZoneLocal"), t("csv.count")],
      ...data.hiresByMonth.map((point) => [t("csv.hires"), point.month, String(point.count)]),
    ];
    const blob = new Blob([String.fromCharCode(0xfeff) + toSafeCsv(rows)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `harly-report-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  // The period is stated once, on the Period filter; hints compare with the
  // previous period instead of repeating it.
  const stats = [
    {
      icon: Users,
      label: t("stats.applications"),
      value: comparison.applications.current.toLocaleString(locale),
      hint: t("stats.previousHint", { label: previousLabel, value: comparison.applications.previous.toLocaleString(locale) }),
      delta: comparison.applications.deltaPct,
    },
    {
      icon: Briefcase,
      label: t("stats.hires"),
      value: comparison.hires.current.toLocaleString(locale),
      hint: t("stats.previousHint", { label: previousLabel, value: comparison.hires.previous.toLocaleString(locale) }),
      delta: comparison.hires.deltaPct,
    },
    {
      icon: Clock,
      label: t("stats.avgTimeToHire"),
      value: formatDays(t, summary.avgTimeToHireDays),
      hint: summary.avgTimeToHireDays == null
        ? t("stats.noHires")
        : t("stats.medianHint", { median: formatDays(t, data.timeToHireStats.medianDays) }),
      delta: comparison.avgTimeToHireDays.deltaPct,
      invertDelta: true,
    },
    {
      icon: TrendingUp,
      label: t("stats.offerAcceptance"),
      value: formatPercent(summary.offerAcceptRate),
      hint: offersDecided > 0
        ? t("stats.offersDecided", { accepted: summary.offers.accepted, decided: offersDecided })
        : t("stats.noOffersDecided"),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("title")}
        actions={
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("filtersLabel")}>
          <span className="text-caption text-soft-ink">{formatDataAsOf(t, locale, data.generatedAt, data.timeZone)}</span>
          <FilterChip
            label={t("period")}
            value={String(comparison.rangeDays)}
            onChange={(v) => router.push(`/dashboard/reports?range=${v}`)}
            options={rangeOptions.map((o) => o.value)}
            labelMap={Object.fromEntries(rangeOptions.map((o) => [o.value, o.label]))}
            allValue={String(comparison.rangeDays)}
          />
          <Button variant="outline" onClick={exportReportCsv}>
            <Download className="size-4" />
            {t("exportCsv")}
          </Button>
        </div>
        }
      />

      <StatTileRow label={t("stats.label")}>
        {stats.map((stat) => (
          <StatTile
            key={stat.label}
            icon={stat.icon}
            label={stat.label}
            value={stat.value}
            hint={stat.hint}
            delta={stat.delta !== undefined ? <DeltaBadge value={stat.delta} invert={stat.invertDelta} /> : undefined}
          />
        ))}
      </StatTileRow>

      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.15 }}
      >
        <Tile className="gap-5 p-5">
          <CardHead
            icon={LineChart}
            title={t("trend.title")}
            subtitle={t(`trend.scope.${data.trend.bucket}`)}
          />
          {trendHasData ? (
            <>
              <TrendChart series={trendSeries} />
              <ChartTable
                caption={t("trend.periodCaption", { range: rangeLower })}
                headers={[t("table.period"), t("table.applications"), t("table.hires")]}
                rows={data.trend.points.map((point, i) => [trendLabels[i].sub, point.applications, point.hires])}
              />
            </>
          ) : (
            <EmptyPanel text={t("trend.empty")} action={jobsAction} />
          )}
        </Tile>
      </motion.div>

      <motion.section
        initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.2 }}
        className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
      >
        <Tile className="gap-5 p-5">
          <CardHead
            icon={Funnel}
            title={t("funnel.title")}
            subtitle={t("funnel.subtitle", { range: rangeLower })}
          />
          {hasFunnel ? (
            <>
              <FunnelChart stages={funnelStages} />
              <ChartTable
                caption={t("funnel.caption", { range: rangeLower })}
                headers={[
                  t("table.stage"),
                  t("table.reached"),
                  t("table.shareOfApplications"),
                  t("table.activeNow"),
                ]}
                rows={funnelStages.map((stage) => [
                  stage.name,
                  stage.count,
                  formatPercent(stage.pct),
                  stage.activeNow,
                ])}
              />
            </>
          ) : (
            <EmptyPanel text={t("funnel.empty")} action={pipelineAction} />
          )}
        </Tile>

        <Tile className="gap-5 p-5">
          <CardHead
            icon={Hourglass}
            title={t("timeToHire.title")}
            subtitle={t("timeToHire.subtitle", { range: rangeLower })}
          />
          {hasTimeToHire ? (
            <div className="space-y-4">
              <Histogram data={timeToHireBuckets} />
              <p className="text-xs text-soft-ink">
                {t("timeToHire.stats", {
                  median: formatDays(t, data.timeToHireStats.medianDays),
                  average: formatDays(t, summary.avgTimeToHireDays),
                  measured: data.timeToHireStats.measured,
                })}
              </p>
              <ChartTable
                caption={t("timeToHire.caption", { range: rangeLower })}
                headers={[t("table.daysToHire"), t("table.hires")]}
                rows={timeToHireBuckets.map((bucket) => [bucket.bucket, bucket.count])}
              />
            </div>
          ) : (
            <EmptyPanel text={t("timeToHire.empty", { range: rangeLower })} action={pipelineAction} />
          )}
        </Tile>
      </motion.section>

      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.25 }}
      >
        <Tile className="gap-5 p-5">
          <CardHead
            icon={Target}
            title={t("sources.title")}
            subtitle={t("sources.subtitle", { range: rangeLower })}
          />
          {sourceData.length ? (
            <SourceBars sources={sourceData} />
          ) : (
            <EmptyPanel text={t("sources.empty", { range: rangeLower })} action={jobsAction} />
          )}
        </Tile>
      </motion.div>

      {diversity ? (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.3 }}
        >
          <DiversityPanel report={diversity} rangeLabel={rangeLower} />
        </motion.div>
      ) : null}

      <p className="px-1 text-caption text-soft-ink">
        {t("footerTotals", {
          openRoles: summary.openRoles.toLocaleString(locale),
          candidates: summary.totalCandidates.toLocaleString(locale),
        })}
      </p>
    </div>
  );
}
