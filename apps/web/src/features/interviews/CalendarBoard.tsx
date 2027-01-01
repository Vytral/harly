"use client";

import type { ComponentProps } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { ViewerOnly, useViewerTimeZone } from "@/lib/date-hydration";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useLocale, useTranslations } from "next-intl";

import {
  interviewModeLabel,
  interviewTypeLabel,
  type InterviewMode,
  type UpcomingInterviewItem,
} from "@/features/interviews/shared";
import {
  ArrowUpRightIcon,
  CalendarIcon,
  CaretLeftIcon,
  CaretRightIcon,
  MapPinIcon,
  PhoneIcon,
  VideoCameraIcon,
} from "@/components/ui/icons/phosphor";
import { FilterPill } from "@/components/ui/FilterPill";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { duration, easing, resolveTransition } from "@/lib/motion";
import { cn } from "@/lib/utils";

const MODE_ICON: Record<
  InterviewMode,
  React.ComponentType<{ className?: string }>
> = {
  video: VideoCameraIcon,
  phone: PhoneIcon,
  onsite: MapPinIcon,
};

const MODE_TONE: Record<InterviewMode, string> = {
  video: "bg-lime-wash text-sage-ink",
  phone: "bg-status-quiet text-status-quiet-ink",
  onsite: "bg-warning-clay/10 text-warning-clay",
};

const MAX_VISIBLE_PER_DAY = 3;
const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

type FilterOption = { value: string; label: string };

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function buildMonthGrid(monthStart: Date): Date[] {
  const gridStart = new Date(monthStart);
  gridStart.setDate(gridStart.getDate() - gridStart.getDay());
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart);
    d.setDate(d.getDate() + i);
    return d;
  });
}

/** Sunday of the week that contains `date`, at local midnight. */
function startOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - d.getDay());
  return d;
}

function isoDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Days and times are the viewer's: the server cannot lay them out. */
export function CalendarBoard(props: ComponentProps<typeof Board>) {
  return (
    <ViewerOnly fallback={<div aria-busy="true"><Skeleton className="h-[32rem] w-full rounded-[var(--radius-card)]" /></div>}>
      <Board {...props} />
    </ViewerOnly>
  );
}

function Board({
  focusDate,
  monthParam,
  monthLabel,
  interviews,
  jobOptions,
  interviewerOptions,
  initialView = "month",
  scope = "all",
  canSeeEveryone = false,
}: {
  /** `YYYY-MM-DD` to open on (from `?date=`): that day starts selected. */
  focusDate: string | null;
  monthParam: string;
  monthLabel: string;
  interviews: UpcomingInterviewItem[];
  jobOptions: FilterOption[];
  interviewerOptions: FilterOption[];
  initialView?: "month" | "week";
  /** Whose interviews are loaded: everyone's, or only the viewer's. */
  scope?: "all" | "mine";
  /** The viewer may switch between the two. */
  canSeeEveryone?: boolean;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.interviews.calendarBoard");
  const ilt = useTranslations("labels.interviews");
  const locale = useLocale();
  const router = useRouter();
  const shouldReduceMotion = useReducedMotion();
  const [jobFilter, setJobFilter] = useState("all");
  const [interviewerFilter, setInterviewerFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [selectedDay, setSelectedDay] = useState<string | null>(() => {
    if (!focusDate) return null;
    const [y, m, d] = focusDate.split("-").map(Number);
    return dayKey(new Date(y, m - 1, d));
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [view, setView] = useState<"month" | "week">(initialView);
  // The week on screen. It starts on the focused day, or today when that is in
  // this month, or the first week of the month.
  const [weekStart] = useState<Date>(() => {
    if (focusDate) {
      const [y, m, d] = focusDate.split("-").map(Number);
      return startOfWeek(new Date(y, m - 1, d));
    }
    const now = new Date();
    const [y, m] = monthParam.split("-").map(Number);
    return startOfWeek(
      now.getFullYear() === y && now.getMonth() === m - 1 ? now : new Date(y, m - 1, 1),
    );
  });
  const detailRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (selectedDay) {
      detailRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }, [selectedDay]);

  const [year, month] = monthParam.split("-").map(Number);
  const grid = useMemo(
    () => buildMonthGrid(new Date(year, month - 1, 1)),
    [year, month],
  );
  const today = dayKey(new Date());

  const filtered = useMemo(() => {
    return interviews.filter((iv) => {
      if (jobFilter !== "all" && iv.jobId !== jobFilter) return false;
      if (interviewerFilter !== "all" && iv.interviewerId !== interviewerFilter)
        return false;
      if (typeFilter !== "all" && iv.type !== typeFilter) return false;
      return true;
    });
  }, [interviews, jobFilter, interviewerFilter, typeFilter]);

  const byDay = useMemo(() => {
    const map = new Map<string, UpcomingInterviewItem[]>();
    for (const iv of filtered) {
      const key = dayKey(new Date(iv.scheduledAt));
      const arr = map.get(key) ?? [];
      arr.push(iv);
      map.set(key, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    }
    return map;
  }, [filtered]);

  const scopeQuery = scope === "mine" && canSeeEveryone ? "&scope=mine" : "";

  function goToMonth(offset: number) {
    const next = new Date(year, month - 1 + offset, 1);
    const param = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
    router.push(`/dashboard/calendars?month=${param}${scopeQuery}`);
  }

  function goToday() {
    const now = new Date();
    const param = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    router.push(
      view === "week"
        ? `/dashboard/calendars?date=${isoDay(now)}&view=week${scopeQuery}`
        : `/dashboard/calendars?month=${param}${scopeQuery}`,
    );
  }

  function goToWeek(offsetWeeks: number) {
    const next = new Date(weekStart);
    next.setDate(next.getDate() + offsetWeeks * 7);
    // A server round trip loads the data around the new week.
    router.push(`/dashboard/calendars?date=${isoDay(next)}&view=week${scopeQuery}`);
  }

  function switchScope(next: "all" | "mine") {
    const base = view === "week" ? `date=${isoDay(weekStart)}&view=week` : `month=${monthParam}`;
    router.push(`/dashboard/calendars?${base}${next === "mine" ? "&scope=mine" : ""}`);
  }

  const weekDays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const d = new Date(weekStart);
        d.setDate(d.getDate() + i);
        return d;
      }),
    [weekStart],
  );
  // What is on screen. The server sends a window wider than the grid so every
  // browser zone is covered; counts and the empty state only look at the grid.
  const shownCount = useMemo(() => {
    const keys = new Set((view === "week" ? weekDays : grid).map(dayKey));
    return filtered.filter((iv) => keys.has(dayKey(new Date(iv.scheduledAt)))).length;
  }, [filtered, view, weekDays, grid]);
  const weekLabel = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, month: "short", day: "numeric" });
    return `${fmt.format(weekDays[0]!)} – ${fmt.format(weekDays[6]!)}`;
  }, [weekDays, locale, viewerZone]);

  const selectedDayInterviews = selectedDay
    ? (byDay.get(selectedDay) ?? [])
    : [];
  const hasAnyFilter =
    jobFilter !== "all" || interviewerFilter !== "all" || typeFilter !== "all";
  const selectedDayHeading = useMemo(() => {
    if (!selectedDay) return "";
    const [y, m, d] = selectedDay.split("-").map(Number);
    return new Date(y, m, d).toLocaleDateString(locale, { timeZone: viewerZone,
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  }, [selectedDay, locale, viewerZone]);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <FilterPill
            label={t("filters.job")}
            value={jobFilter}
            onChange={setJobFilter}
            options={jobOptions.map((o) => o.value)}
            labelMap={{ all: t("filters.all"), ...Object.fromEntries(jobOptions.map((o) => [o.value, o.label])) }}
            allValue="all"
          />
          <FilterPill
            label={t("filters.interviewer")}
            value={interviewerFilter}
            onChange={setInterviewerFilter}
            options={interviewerOptions.map((o) => o.value)}
            labelMap={{ all: t("filters.all"), ...Object.fromEntries(interviewerOptions.map((o) => [o.value, o.label])) }}
            allValue="all"
          />
          <FilterPill
            label={t("filters.type")}
            value={typeFilter}
            onChange={setTypeFilter}
            options={["all", "screening", "culture_fit", "technical", "onsite", "final"]}
            labelMap={{
              all: t("filters.all"),
              screening: t("types.screening"),
              culture_fit: t("types.cultureFit"),
              technical: t("types.technical"),
              onsite: t("types.onsite"),
              final: t("types.finalRound"),
            }}
            allValue="all"
          />
          {hasAnyFilter ? (
            <button
              type="button"
              onClick={() => {
                setJobFilter("all");
                setInterviewerFilter("all");
                setTypeFilter("all");
              }}
              className="rounded-full px-2 py-1 text-[13px] font-medium text-soft-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              {t("filters.clear")}
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSeeEveryone ? (
            <div className="flex items-center gap-1 rounded-full bg-soft-kraft p-1" role="group" aria-label={t("scopeLabel")}>
              {(["all", "mine"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={scope === option}
                  onClick={() => switchScope(option)}
                  className={cn(
                    "h-7 rounded-full px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                    scope === option ? "bg-card text-near-ink shadow-sm" : "text-soft-ink hover:text-near-ink",
                  )}
                >
                  {t(option === "all" ? "scopeAll" : "scopeMine")}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-1 rounded-full bg-soft-kraft p-1" role="group" aria-label={t("viewLabel")}>
            {(["month", "week"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className={cn(
                  "h-7 rounded-full px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                  view === option ? "bg-card text-near-ink shadow-sm" : "text-soft-ink hover:text-near-ink",
                )}
              >
                {t(option === "month" ? "viewMonth" : "viewWeek")}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => (view === "week" ? goToWeek(-1) : goToMonth(-1))}
              className="inline-flex size-9 items-center justify-center rounded-full bg-soft-kraft text-near-ink transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink active:scale-[0.97]"
              aria-label={view === "week" ? t("previousWeek") : t("previousMonth")}
            >
              <CaretLeftIcon className="size-4" />
            </button>
            <button
              type="button"
              onClick={goToday}
              className="h-9 rounded-full bg-soft-kraft px-4 text-[13px] font-medium text-near-ink transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink active:scale-[0.97]"
            >
              {view === "week" ? weekLabel : monthLabel}
            </button>
            <button
              type="button"
              onClick={() => (view === "week" ? goToWeek(1) : goToMonth(1))}
              className="inline-flex size-9 items-center justify-center rounded-full bg-soft-kraft text-near-ink transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink active:scale-[0.97]"
              aria-label={view === "week" ? t("nextWeek") : t("nextMonth")}
            >
              <CaretRightIcon className="size-4" />
            </button>
          </div>
        </div>
      </header>

      <p className="text-[13px] text-soft-ink">
        {hasAnyFilter
          ? t("summaryFiltered", { count: shownCount })
          : t("summary", { count: shownCount })}
      </p>

      {/* Mobile: agenda list grouped by day (7-col grid is unreadable under sm) */}
      <div className="space-y-3 sm:hidden">
        {filtered.length === 0
          ? null
          : [...byDay.entries()]
              .sort(([a], [b]) => (a > b ? 1 : -1))
              .map(([key, dayInterviews]) => {
                const [y, m, d] = key.split("-").map(Number);
                const heading = new Date(y, m, d).toLocaleDateString(locale, { timeZone: viewerZone,
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                });
                return (
                  <div key={key} className="space-y-1.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-soft-ink">
                      {heading}
                    </h3>
                    <div className="space-y-1.5">
                      {dayInterviews.map((iv) => {
                        const ModeIcon = MODE_ICON[iv.mode];
                        return (
                          <Link
                            key={iv.id}
                            href={`/dashboard/candidates/${iv.candidateId}`}
                            className="flex items-center gap-3 rounded-[var(--radius-inner)] bg-card px-3 py-2.5 shadow-[var(--shadow-card)] transition-colors hover:bg-row-wash"
                          >
                            <span className="w-14 shrink-0 text-xs font-medium tabular-nums text-soft-ink">
                              {new Date(iv.scheduledAt).toLocaleTimeString(
                                locale,
                                { timeZone: viewerZone,
                                  hour: "numeric",
                                  minute: "2-digit",
                                },
                              )}
                            </span>
                            <span
                              className={cn(
                                "inline-flex size-7 shrink-0 items-center justify-center rounded-full",
                                MODE_TONE[iv.mode],
                              )}
                            >
                              <ModeIcon className="size-3.5" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {iv.candidateName}
                              </span>
                              <span className="block truncate text-xs text-soft-ink">
                                {interviewTypeLabel(iv.type, ilt)} · {iv.jobTitle}
                              </span>
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
      </div>

      {view === "week" ? (
        <div
          className="hidden overflow-hidden rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)] sm:block"
          role="grid"
          aria-label={t("weekGridLabel", { week: weekLabel })}
        >
          <div role="row" className="grid grid-cols-7 divide-x divide-hairline">
            {weekDays.map((date) => {
              const key = dayKey(date);
              const dayInterviews = byDay.get(key) ?? [];
              const isToday = key === today;
              return (
                <div key={key} role="gridcell" className={cn("min-h-64 space-y-1.5 p-2", isToday && "bg-lime-wash")}>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-soft-ink">
                    {date.toLocaleDateString(locale, { timeZone: viewerZone, weekday: "short", day: "numeric" })}
                  </p>
                  {dayInterviews.map((iv) => {
                    const ModeIcon = MODE_ICON[iv.mode];
                    return (
                      <Link
                        key={iv.id}
                        href={`/dashboard/candidates/${iv.candidateId}`}
                        className={cn(
                          "block rounded-[var(--radius-inner)] px-2 py-1.5 text-xs transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                          MODE_TONE[iv.mode],
                          iv.status === "canceled" && "line-through opacity-60",
                        )}
                      >
                        <span className="flex items-center gap-1 font-medium tabular-nums">
                          <ModeIcon className="size-3 shrink-0" />
                          {new Date(iv.scheduledAt).toLocaleTimeString(locale, { timeZone: viewerZone, hour: "numeric", minute: "2-digit" })}
                        </span>
                        <span className="block truncate font-medium">{iv.candidateName}</span>
                        <span className="block truncate opacity-80">
                          {iv.title ?? interviewTypeLabel(iv.type, ilt)}
                        </span>
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        {view === "month" ? <motion.div
          key={monthParam}
          initial={shouldReduceMotion ? false : { opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          exit={shouldReduceMotion ? undefined : { opacity: 0, x: -8 }}
          transition={resolveTransition({ duration: duration.fast, ease: easing.easeOut }, Boolean(shouldReduceMotion))}
          className="hidden overflow-hidden rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)] sm:block"
        >
          <div
            className="grid grid-cols-7 border-b border-hairline"
            aria-hidden="true"
          >
            {WEEKDAY_KEYS.map((d) => (
              <div
                key={d}
                className="px-2 py-3 text-center text-[11px] font-medium uppercase tracking-wide text-soft-ink"
              >
                {t(`weekdays.${d}`)}
              </div>
            ))}
          </div>
          <div
            className="grid grid-cols-7"
            role="grid"
            aria-label={t("gridLabel", { month: monthLabel })}
          >
            {Array.from({ length: Math.ceil(grid.length / 7) }, (_, week) => (
              <div key={week} role="row" className="contents">
                {grid.slice(week * 7, week * 7 + 7).map((date) => {
              const key = dayKey(date);
              const dayInterviews = byDay.get(key) ?? [];
              const isCurrentMonth = date.getMonth() === month - 1;
              const isToday = key === today;
              const visible = dayInterviews.slice(0, MAX_VISIBLE_PER_DAY);
              const overflow = dayInterviews.length - visible.length;
              const dateLabel = date.toLocaleDateString(locale, { timeZone: viewerZone,
                weekday: "long",
                month: "long",
                day: "numeric",
              });

              return (
                <button
                  key={key}
                  type="button"
                  role="gridcell"
                  aria-label={t("dayLabel", {
                    date: dateLabel,
                    count: dayInterviews.length,
                    today: isToday ? "true" : "false",
                  })}
                  aria-selected={selectedDay === key}
                  onClick={() =>
                    setSelectedDay(selectedDay === key ? null : key)
                  }
                  className={cn(
                    "flex min-h-28 flex-col items-stretch gap-1 border-b border-r border-hairline p-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink [&:nth-child(7n)]:border-r-0",
                    !isCurrentMonth && "bg-card-inset/60 text-quiet-mist",
                    isToday && "bg-lime-wash",
                    "hover:bg-row-wash",
                    selectedDay === key && "bg-row-wash",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "inline-flex size-6 items-center justify-center rounded-full text-xs font-medium tabular-nums",
                      isToday && "bg-chartreuse-signal text-chartreuse-ink",
                    )}
                  >
                    {date.getDate()}
                  </span>
                  <div
                    aria-hidden="true"
                    className="flex flex-1 flex-col gap-1"
                  >
                    {visible.map((iv) => {
                      const ModeIcon = MODE_ICON[iv.mode];
                      return (
                        <span
                          key={iv.id}
                          className={cn(
                            "flex items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-medium",
                            MODE_TONE[iv.mode],
                          )}
                        >
                          <ModeIcon className="size-3 shrink-0" />
                          <span className="truncate">
                            {new Date(iv.scheduledAt).toLocaleTimeString(locale, { timeZone: viewerZone,
                              hour: "numeric",
                              minute: "2-digit",
                            })}{" "}
                            {iv.candidateName}
                          </span>
                        </span>
                      );
                    })}
                    {overflow > 0 ? (
                      <span className="px-1.5 text-[11px] font-medium text-soft-ink">
                        {t("overflow", { count: overflow })}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
                })}
              </div>
            ))}
          </div>
        </motion.div> : null}
      </AnimatePresence>

      <AnimatePresence>
        {view === "month" && selectedDay ? (
          <motion.div
            ref={detailRef}
            initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
            transition={resolveTransition({ duration: duration.fast, ease: easing.easeOut }, Boolean(shouldReduceMotion))}
          >
            <Card>
              <CardContent className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold tracking-tight">
                    {selectedDayHeading}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setSelectedDay(null)}
                    className="text-xs font-medium text-soft-ink hover:text-near-ink"
                  >
                    {t("close")}
                  </button>
                </div>
                <div className="space-y-1.5">
                  {selectedDayInterviews.length === 0 ? (
                    <p className="py-2 text-sm text-soft-ink">
                      {t("noInterviewsOnDay")}
                    </p>
                  ) : null}
                  {selectedDayInterviews.map((iv) => {
                    const ModeIcon = MODE_ICON[iv.mode];
                    const isExpanded = expandedId === iv.id;
                    const hasDetails = Boolean(
                      iv.location || iv.notes || iv.meetLink || iv.title,
                    );
                    return (
                      <div
                        key={iv.id}
                        className="rounded-[var(--radius-inner)] transition-colors hover:bg-row-wash"
                      >
                        <div className="flex items-center gap-3 px-2 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedId(isExpanded ? null : iv.id)
                            }
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            aria-expanded={isExpanded}
                          >
                            <span className="w-16 shrink-0 text-xs font-medium tabular-nums text-soft-ink">
                              {new Date(iv.scheduledAt).toLocaleTimeString(
                                locale,
                                { timeZone: viewerZone,
                                  hour: "numeric",
                                  minute: "2-digit",
                                },
                              )}
                            </span>
                            <span
                              className={cn(
                                "inline-flex size-7 shrink-0 items-center justify-center rounded-full",
                                MODE_TONE[iv.mode],
                              )}
                            >
                              <ModeIcon className="size-3.5" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {iv.title || iv.candidateName}
                              </span>
                              <span className="block truncate text-xs text-soft-ink">
                                {interviewTypeLabel(iv.type, ilt)} · {iv.jobTitle} ·{" "}
                                {interviewModeLabel(iv.mode, ilt)}
                              </span>
                            </span>
                            {iv.interviewerName ? (
                              <UserAvatar
                                name={iv.interviewerName}
                                src={iv.interviewerImage}
                                size="sm"
                                className="size-6 shrink-0 text-[10px]"
                              />
                            ) : null}
                            <Badge variant="neutral" className="shrink-0">
                              {t("duration", { minutes: iv.durationMins })}
                            </Badge>
                          </button>
                          <Link
                            href={`/dashboard/candidates/${iv.candidateId}`}
                            className="shrink-0 text-soft-ink transition-colors hover:text-near-ink"
                            title={t("openCandidate")}
                          >
                            <ArrowUpRightIcon className="size-4" />
                          </Link>
                        </div>
                        <AnimatePresence initial={false}>
                          {isExpanded && hasDetails ? (
                            <motion.div
                              initial={
                                shouldReduceMotion
                                  ? false
                                  : { height: 0, opacity: 0 }
                              }
                              animate={{ height: "auto", opacity: 1 }}
                              exit={
                                shouldReduceMotion
                                  ? undefined
                                  : { height: 0, opacity: 0 }
                              }
                              transition={resolveTransition({ duration: duration.fast, ease: easing.easeOut }, Boolean(shouldReduceMotion))}
                              className="overflow-hidden"
                            >
                              <div className="space-y-1.5 border-t border-border/60 px-2 py-2.5 pl-[4.75rem] text-xs text-soft-ink">
                                <div>
                                  <span className="font-medium text-near-ink">
                                    {iv.candidateName}
                                  </span>{" "}
                                  ·{" "}
                                  {new Date(iv.scheduledAt).toLocaleDateString(
                                    locale,
                                    { timeZone: viewerZone,
                                      weekday: "short",
                                      month: "short",
                                      day: "numeric",
                                    },
                                  )}
                                </div>
                                {iv.location ? (
                                  <div className="flex items-center gap-1.5">
                                    <MapPinIcon className="size-3.5 shrink-0" />
                                    <span>{iv.location}</span>
                                  </div>
                                ) : null}
                                {iv.meetLink ? (
                                  <div className="flex items-center gap-1.5">
                                    <VideoCameraIcon className="size-3.5 shrink-0" />
                                    <a
                                      href={iv.meetLink}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="truncate text-sage-ink hover:underline"
                                    >
                                      {iv.meetLink}
                                    </a>
                                  </div>
                                ) : null}
                                {iv.notes ? (
                                  <p className="whitespace-pre-wrap text-near-ink/80">
                                    {iv.notes}
                                  </p>
                                ) : null}
                                {iv.gcalEventId ? (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      window.open(
                                        `https://calendar.google.com/calendar/r/search?q=${encodeURIComponent(iv.gcalEventId!)}`,
                                        "_blank",
                                        "noopener,noreferrer",
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 text-near-ink/80 transition-colors hover:text-near-ink"
                                  >
                                    {t("viewInGoogleCalendar")}
                                    <ArrowUpRightIcon className="size-3" />
                                  </button>
                                ) : null}
                              </div>
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {shownCount === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
            <CalendarIcon className="size-8 text-quiet-mist" />
            <p className="text-sm font-medium">{t("emptyTitle")}</p>
            <p className="max-w-sm text-sm text-soft-ink">
              {hasAnyFilter
                ? t("emptyFilteredDescription")
                : t("emptyDescription")}
            </p>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
