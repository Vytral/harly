"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BarChart3, TrendingDown, TrendingUp } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { HiringPerformance as PerfData } from "@/features/dashboard/widgets";
import { cn } from "@/lib/utils";
import { Tile } from "./primitives";
import { TrendChart, type TrendSeries } from "@/features/reports/charts";
import { CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

type ChartMetric = "applications" | "interviews" | "hires";

export function HiringPerformance({
  data,
  className,
}: {
  data: PerfData;
  className?: string;
}) {
  const t = useTranslations("shell.hiringPerformance");
  const locale = useLocale();
  const [metric, setMetric] = useState<ChartMetric>("applications");

  // One bar per local day, labelled in the UI locale (the same chart as Reports).
  const chartSeries: TrendSeries[] = useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short", day: "numeric" });
    const long = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
    const toDate = (key: string) => {
      const [y, m, d] = key.split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, d));
    };
    return [
      {
        key: metric,
        label: t(metric),
        color: "var(--chart-1)",
        points: data.series[metric].map((p) => ({
          label: day.format(toDate(p.key)),
          sub: long.format(toDate(p.key)),
          value: p.value,
        })),
      },
    ];
  }, [data.series, metric, locale, t]);

  const kpis = [
    { key: "applications", ...data.metrics.applications },
    { key: "interviews", ...data.metrics.interviews },
    { key: "hires", ...data.metrics.hires },
    { key: "offerAcceptance", ...data.metrics.offerAcceptance },
  ];

  // A brand-new workspace has nothing to chart. Show quiet dashes and one line
  // of explanation instead of a flat zero line and "+0%" deltas.
  const empty =
    !data.metrics.applications.value &&
    !data.metrics.interviews.value &&
    !data.metrics.hires.value;

  return (
    <Tile className={className}>
      <CardHeader
        className="pt-5"
        title={t("title")}
        action={
        <div className="flex items-center gap-2">
          {empty ? null : (
            <Select
              value={metric}
              onValueChange={(v) => setMetric(v as ChartMetric)}
            >
              <SelectTrigger size="sm" className="w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["applications", "interviews", "hires"] as const).map((key) => (
                  <SelectItem key={key} value={key}>
                    {t(key)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        }
      />

      <div className="grid gap-5 px-5 pb-5 pt-4 2xl:grid-cols-[minmax(260px,0.9fr)_1.3fr]">
        <div className="grid grid-cols-2 gap-3">
          {kpis.map((kpi) => {
            // A null value or delta means "no data" (for example, no offers were
            // decided), so it renders as a dash rather than a misleading zero.
            const delta = empty ? null : kpi.deltaPct;
            const hasDelta = delta != null;
            const up = delta != null && delta >= 0;
            return (
              <div
                key={kpi.key}
                className="rounded-[var(--radius-inner)] bg-card-inset p-4"
              >
                <p className="truncate text-[12.5px] font-medium text-soft-ink">
                  {t(kpi.key)}
                </p>
                <p className="font-display mt-1.5 text-[28px] leading-none tabular-nums text-near-ink">
                  {empty || kpi.value == null
                    ? "—"
                    : kpi.isRate
                      ? `${kpi.value}%`
                      : kpi.value}
                </p>
                <p
                  className={cn(
                    "mt-1 flex items-center gap-1 text-xs font-medium",
                    !hasDelta
                      ? "text-soft-ink"
                      : up
                        ? "text-success-olive"
                        : "text-danger-rust",
                  )}
                >
                  {hasDelta ? (
                    up ? (
                      <TrendingUp className="size-3.5" />
                    ) : (
                      <TrendingDown className="size-3.5" />
                    )
                  ) : null}
                  {hasDelta ? (
                    <>
                      {up ? "+" : ""}
                      {kpi.deltaPct}
                      {kpi.isRate ? "pp" : "%"}
                    </>
                  ) : (
                    "—"
                  )}
                  {empty ? null : (
                    <span className="font-normal text-soft-ink">
                      {t("vsPrevious")}
                    </span>
                  )}
                </p>
              </div>
            );
          })}
        </div>

        <div className="flex min-w-0 items-center">
          {empty ? (
            <EmptyState
              variant="filtered"
              className="w-full py-8"
              icon={BarChart3}
              title={t("emptyTitle")}
              description={t("emptyText")}
            />
          ) : (
            <div className="w-full min-w-0">
              <TrendChart series={chartSeries} />
            </div>
          )}
        </div>
      </div>
    </Tile>
  );
}
