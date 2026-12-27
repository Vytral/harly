import Link from "next/link";
import type { Route } from "next";
import { CalendarClock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { reviewSessionHref } from "@/features/review-session/shared";

import type { listMyInterviewsToday } from "./my-today";
import { interviewTypeLabel } from "./shared";

/** The viewer's interviews of the day, in their own time zone. */
export function MyTodayList({
  interviews,
  timeZone,
}: {
  interviews: Awaited<ReturnType<typeof listMyInterviewsToday>>;
  timeZone: string;
}) {
  const t = useTranslations("shell.work.today");
  const labels = useTranslations("labels.interviews");
  const time = new Intl.DateTimeFormat(useLocale(), { hour: "numeric", minute: "2-digit", timeZone });
  const prepare = reviewSessionHref({
    kind: "ids",
    applicationIds: [...new Set(interviews.map((row) => row.applicationId))],
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-page text-near-ink">{t("title")}</h1>
        <div className="flex flex-wrap gap-2">
          {interviews.length > 0 ? (
            <Button asChild>
              <Link href={prepare as Route}>{t("prepare")}</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href="/dashboard/calendars">{t("calendar")}</Link>
          </Button>
        </div>
      </div>
      <p className="text-[13px] text-soft-ink">{t("zone", { zone: timeZone })}</p>
      {interviews.length > 0 ? (
        <Card className="gap-0 overflow-hidden py-0">
          <ul className="divide-y divide-hairline">
            {interviews.map((row) => (
              <li key={row.id}>
                <Link
                  href={`/dashboard/candidates/${row.candidateId}?application=${row.applicationId}` as Route}
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink sm:px-5"
                >
                  <span className="w-16 shrink-0 text-xs font-medium tabular-nums text-soft-ink">
                    {time.format(row.scheduledAt)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {row.firstName} {row.lastName}
                    </span>
                    <span className="block truncate text-xs text-soft-ink">
                      {row.title ?? interviewTypeLabel(row.type, labels)} · {row.jobTitle}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <EmptyState icon={CalendarClock} title={t("emptyTitle")} description={t("emptyDescription")} />
      )}
    </div>
  );
}
