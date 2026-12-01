"use client";

import { useTranslations } from "next-intl";
import { Clock } from "lucide-react";

import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { RelativeTime, ShortDate, ShortTime, useDaysSince } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

/**
 * Cells shared by the lists of applications (the job's Applications tab and
 * the pipeline list): days in stage against the SLA, the next interview or one
 * waiting for an outcome, and the last activity. Text first; colour only adds
 * to it (amber + clock when past the SLA).
 */

/** "4 d" in the current stage; amber with a clock once the stage's SLA has passed. */
export function DaysInStageCell({
  enteredAt,
  slaDays,
  className,
}: {
  enteredAt: string;
  slaDays: number;
  className?: string;
}) {
  const t = useTranslations("features.pipeline.cells");
  const days = useDaysSince(enteredAt);
  const over = days >= slaDays;
  return (
    <span
      title={over ? t("overSla", { days: slaDays }) : t("slaHint", { days: slaDays })}
      className={cn(
        "inline-flex items-center gap-1 text-small tabular-nums",
        over ? "font-medium text-warning-ink" : "text-soft-ink",
        className,
      )}
    >
      {over ? <Clock aria-hidden className="size-3.5 shrink-0" /> : null}
      {t("daysShort", { days })}
      {over ? <span className="sr-only">{t("overSla", { days: slaDays })}</span> : null}
    </span>
  );
}

export function NextInterviewCell({
  nextInterviewAt,
  needsOutcome,
}: {
  nextInterviewAt: string | null;
  needsOutcome: boolean;
}) {
  const t = useTranslations("features.pipeline.cells");
  if (needsOutcome) {
    return (
      <StatusPill tone="warning" size="sm">
        {t("needsOutcome")}
      </StatusPill>
    );
  }
  if (nextInterviewAt) {
    return (
      <span className="text-small text-near-ink tabular-nums">
        <ShortDate value={nextInterviewAt} />, <ShortTime value={nextInterviewAt} />
      </span>
    );
  }
  return <span className="text-small text-faint-ink">—</span>;
}

/** The application's owner as a person: photo (or initials) and name; a dash when nobody owns it. */
export function OwnerCell({ name, image }: { name: string | null; image?: string | null }) {
  if (!name) return <span className="text-small text-faint-ink">—</span>;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-2 text-small text-near-ink">
      <UserAvatar name={name} src={image} size="sm" className="size-5 text-[8px]" />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function LastActivityCell({ at }: { at: string | null }) {
  return at ? (
    <span className="text-small text-soft-ink">
      <RelativeTime value={at} />
    </span>
  ) : (
    <span className="text-small text-faint-ink">—</span>
  );
}
