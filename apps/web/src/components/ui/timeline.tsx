"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { useViewerTimeZone } from "@/lib/date-hydration";

export type TimelineTone = "neutral" | "success" | "warning" | "danger" | "signal";

export type TimelineItem = {
  id: string;
  /** ISO 8601. */
  at: string;
  title: ReactNode;
  detail?: ReactNode;
  actor?: { name: string; avatarUrl?: string | null } | { system: "harly" | "automation" | "ai" };
  icon?: ReactNode;
  tone?: TimelineTone;
  href?: Route;
};

export type TimelineProps = {
  label: string;
  /** Already in display order. */
  items: TimelineItem[];
  empty: ReactNode;
  groupByDay?: boolean;
  compact?: boolean;
  hasMore?: boolean;
  onLoadMore?(): void;
  loading?: boolean;
  /** Level of the day headings. */
  headingLevel?: 2 | 3 | 4;
};

const tones: Record<TimelineTone, string> = {
  neutral: "bg-card-inset text-soft-ink",
  success: "bg-success-olive/15 text-success-olive",
  warning: "bg-warning-clay/10 text-warning-clay",
  danger: "bg-danger-rust/10 text-danger-rust",
  signal: "bg-lime-wash text-near-ink",
};

const subscribe = () => () => {};

/**
 * Server and first client render show ISO dates, so they cannot disagree on
 * time zone or ICU data; the browser's own format replaces them after that.
 */
export function Timeline({
  label,
  items,
  empty,
  groupByDay = false,
  compact = false,
  hasMore = false,
  onLoadMore,
  loading = false,
  headingLevel = 3,
}: TimelineProps) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("ui.timeline");
  const locale = useLocale();
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const [now] = useState(() => Date.now());

  if (items.length === 0 && !loading) return <>{empty}</>;

  const absolute = mounted ? new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }) : null;
  const day = mounted ? new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "full" }) : null;
  const dayKey = (at: string) => (mounted ? new Date(at).toDateString() : at.slice(0, 10));
  const Heading = `h${headingLevel}` as "h2" | "h3" | "h4";

  const groups: { key: string; items: TimelineItem[] }[] = [];
  for (const item of items) {
    const key = groupByDay ? dayKey(item.at) : "";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  }

  const list = (entries: TimelineItem[], name?: string) => (
    <ol aria-label={name} className={cn("flex flex-col", compact ? "gap-2" : "gap-4")}>
      {entries.map((item) => (
        <li key={item.id} className="flex items-start gap-3">
          <span
            aria-hidden
            className={cn(
              "flex shrink-0 items-center justify-center rounded-full [&_svg]:size-3.5",
              compact ? "size-6" : "size-8",
              tones[item.tone ?? "neutral"],
            )}
          >
            {item.icon ?? <span className="size-1.5 rounded-full bg-current" />}
          </span>
          <div className="min-w-0 flex-1 text-small break-words">
            <div className="text-near-ink">
              {item.href ? (
                <Link
                  href={item.href}
                  className="rounded underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  {item.title}
                </Link>
              ) : (
                item.title
              )}
            </div>
            {item.detail ? <div className="mt-0.5 text-soft-ink">{item.detail}</div> : null}
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-soft-ink">
              {item.actor ? (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {"system" in item.actor ? (
                    t(`system.${item.actor.system}`)
                  ) : (
                    <>
                      <span aria-hidden className="inline-flex">
                        <UserAvatar name={item.actor.name} src={item.actor.avatarUrl} size="sm" className="size-5 text-[9px]" />
                      </span>
                      <span className="truncate">{item.actor.name}</span>
                    </>
                  )}
                </span>
              ) : null}
              <time dateTime={item.at} title={absolute?.format(new Date(item.at))}>
                {absolute ? (
                  <>
                    <span aria-hidden>{relativeTime(item.at, now, locale)}</span>
                    <span className="sr-only">{absolute.format(new Date(item.at))}</span>
                  </>
                ) : (
                  item.at.slice(0, 10)
                )}
              </time>
            </div>
          </div>
        </li>
      ))}
    </ol>
  );

  return (
    <div aria-busy={loading || undefined} className="flex flex-col gap-4">
      {groupByDay ? (
        <div role="group" aria-label={label} className="flex flex-col gap-5">
          {groups.map((group) => {
            const heading = day ? day.format(new Date(group.items[0]!.at)) : group.key;
            return (
              <section key={group.key} className="flex flex-col gap-3">
                <Heading className="text-caption font-semibold text-soft-ink">{heading}</Heading>
                {list(group.items, heading)}
              </section>
            );
          })}
        </div>
      ) : (
        list(items, label)
      )}
      <p role="status" className={cn("text-small text-soft-ink", !loading && "sr-only")}>
        {loading ? t("loading") : hasMore ? t("shown", { count: items.length }) : ""}
      </p>
      {hasMore && onLoadMore ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-center"
          aria-disabled={loading || undefined}
          onClick={() => {
            if (!loading) onLoadMore();
          }}
        >
          {t("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/** "5 minutes ago", or "now" under a minute either way. */
export function relativeTime(at: string, now: number, locale: string): string {
  const seconds = (new Date(at).getTime() - now) / 1000;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  }
  return format.format(0, "second");
}
