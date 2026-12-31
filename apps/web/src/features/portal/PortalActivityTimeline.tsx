"use client";

import { useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import {
  CheckCircleIcon,
  ArrowLineRightIcon,
  CalendarIcon,
  StarFillIcon,
  XCircleIcon,
} from "@/components/ui/icons/phosphor";

export type ActivityItem = {
  id: string;
  type: "applied" | "stage_change" | "interview_scheduled" | "interview_completed" | "interview_canceled" | "offer" | "rejected";
  label: string;
  timestamp: Date;
};

type PortalActivityTimelineProps = {
  activities: ActivityItem[];
  compact?: boolean;
  className?: string;
};

const ICON_MAP: Record<ActivityItem["type"], React.ComponentType<{ className?: string }>> = {
  applied: CheckCircleIcon,
  stage_change: ArrowLineRightIcon,
  interview_scheduled: CalendarIcon,
  interview_completed: CheckCircleIcon,
  interview_canceled: XCircleIcon,
  offer: StarFillIcon,
  rejected: XCircleIcon,
};

const DOT_STYLES: Record<ActivityItem["type"], string> = {
  applied: "bg-card-inset text-near-ink",
  stage_change: "bg-card-inset text-near-ink",
  interview_scheduled: "bg-lime-wash text-near-ink",
  interview_completed: "bg-sage-wash text-success-olive",
  interview_canceled: "bg-card-inset text-soft-ink",
  offer: "bg-lime text-lime-ink",
  rejected: "bg-danger-rust/10 text-danger-rust",
};

function formatShortDate(date: Date, locale: string): string {
  // Called in the browser only, after hydration: the viewer's zone.
  return new Intl.DateTimeFormat(locale, {
    timeZone: undefined,
    month: "short",
    day: "numeric",
  }).format(date);
}

function formatRelativeOrAbsolute(date: Date, locale: string, justNow: string): string {
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours === 0) {
      const diffMins = Math.floor(diffMs / (1000 * 60));
      return diffMins <= 1 ? justNow : relative.format(-diffMins, "minute");
    }
    return relative.format(-diffHours, "hour");
  }
  if (diffDays === 1) return relative.format(-1, "day");
  if (diffDays < 7) return relative.format(-diffDays, "day");
  return formatShortDate(date, locale);
}

const noopSubscribe = () => () => {};

/** Relative time depends on the viewer's clock, so it renders after hydration. */
function When({ date }: { date: Date }) {
  const locale = useLocale();
  const t = useTranslations("portal.activity");
  return useSyncExternalStore(noopSubscribe, () => formatRelativeOrAbsolute(date, locale, t("justNow")), () => "");
}

export function PortalActivityTimeline({
  activities,
  compact = false,
  className,
}: PortalActivityTimelineProps) {
  if (activities.length === 0) return null;

  if (compact) {
    return (
      <div className={cn("space-y-2", className)}>
        {activities.map((activity) => (
          <div key={activity.id} className="flex items-center gap-2 text-xs">
            <div className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
            <span className="text-muted-foreground truncate">{activity.label}</span>
            <span className="ml-auto shrink-0 text-muted-foreground/60">
              <When date={activity.timestamp} />
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={cn("relative space-y-0", className)}>
      {activities.map((activity, idx) => {
        const isLast = idx === activities.length - 1;
        const Icon = ICON_MAP[activity.type];

        return (
          <div key={activity.id} className="flex gap-3">
            {/* Timeline rail */}
            <div className="flex flex-col items-center">
              <div
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full",
                  DOT_STYLES[activity.type],
                )}
              >
                <Icon className="size-3.5" />
              </div>
              {!isLast && (
                <div
                  className="my-1 w-px flex-1 bg-hairline"
                  style={{ minHeight: 16 }}
                />
              )}
            </div>
            {/* Content */}
            <div className={cn("pb-4", isLast && "pb-0")}>
              <p className="text-[13.5px] font-medium text-near-ink">{activity.label}</p>
              <p className="mt-0.5 min-h-4 text-[12px] text-soft-ink">
                <When date={activity.timestamp} />
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}