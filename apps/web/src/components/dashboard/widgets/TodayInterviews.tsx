import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import { CalendarClock, CalendarPlus, ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { UserAvatar } from "@/components/ui/UserAvatar";
import type { InterviewsToSchedule, TodayInterview } from "@/features/dashboard/widgets";
import { reviewSessionHref } from "@/features/review-session/shared";
import { Tile, TileHeader, TileLink, EmptyHint } from "./primitives";

/** Google Calendar's day view for a `YYYY-MM-DD` date (no per-event deep link is stored). */
function googleDayUrl(date: string) {
  return `https://calendar.google.com/calendar/r/day/${date.replaceAll("-", "/")}`;
}

/**
 * Today's interviews (each row opens the candidate), then, for people who can
 * book interviews, the candidates sitting in an interview stage with nothing
 * scheduled yet.
 */
export function TodayInterviews({
  interviews,
  scheduling,
  className,
}: {
  interviews: {
    total: number;
    date: string | null;
    /** The viewer's zone: the day and the times shown are theirs. */
    timeZone?: string;
    mine: boolean;
    items: TodayInterview[];
    unclosed: { total: number; items: TodayInterview[] };
  };
  scheduling: InterviewsToSchedule | null;
  className?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("shell.todayInterviews");
  const tReview = useTranslations("features.reviewSession.entry");
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: interviews.timeZone });
  const { date } = interviews;
  const calendarHref = (date ? `/dashboard/calendars?date=${date}` : "/dashboard/calendars") as Route;

  return (
    <Tile className={className}>
      <TileHeader
        icon={CalendarClock}
        title={t("title")}
        count={interviews.total}
        action={
          <span className="flex items-center gap-2">
            {interviews.total > 0 ? (
              <TileLink href={reviewSessionHref({ kind: "today" }) as Route}>{tReview("prepare")}</TileLink>
            ) : null}
            <TileLink href={calendarHref}>{interviews.mine ? t("myCalendar") : t("calendar")}</TileLink>
          </span>
        }
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        {interviews.items.length > 0 ? (
          <ul className="flex-1 space-y-0.5">
            {interviews.items.map((iv) => (
              <li
                key={iv.id}
                className="flex items-start gap-3 rounded-[var(--radius-md)] pr-3 transition-colors hover:bg-row-wash"
              >
                <Link
                  href={`/dashboard/candidates/${iv.candidateId}` as Route}
                  className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--radius-md)] py-2.5 pl-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <span className="w-16 shrink-0 pt-0.5 text-xs font-medium tabular-nums text-soft-ink">
                    {timeFmt.format(new Date(iv.scheduledAt))}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{iv.candidate}</p>
                    <p className="truncate text-xs text-soft-ink">{iv.job}</p>
                    {iv.interviewer ? (
                      <span className="mt-1.5 flex items-center gap-1.5 text-xs text-soft-ink">
                        <UserAvatar
                          name={iv.interviewer}
                          src={iv.interviewerImage}
                          size="sm"
                          className="size-5 text-[10px]"
                        />
                        {iv.interviewer}
                      </span>
                    ) : null}
                  </div>
                  <Badge variant="neutral" dot={false} className="shrink-0">
                    {iv.label}
                  </Badge>
                </Link>
                {iv.inGoogleCalendar && date ? (
                  <a
                    href={googleDayUrl(date)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 pt-3 text-soft-ink hover:text-near-ink"
                    title={t("googleTitle")}
                    aria-label={t("googleAria", { candidate: iv.candidate })}
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyHint
            icon={CalendarClock}
            text={t("empty")}
          />
        )}
        {interviews.total > interviews.items.length ? (
          <Link
            href={calendarHref}
            className="mx-3 mt-1 rounded-[var(--radius-md)] px-3 py-2.5 text-center text-xs font-medium text-soft-ink transition hover:bg-row-wash"
          >
            {t("more", { count: interviews.total - interviews.items.length })}
          </Link>
        ) : null}

        {interviews.unclosed.total > 0 ? (
          <section aria-label={t("needsClosing")} className="mt-3 border-t border-hairline pt-3">
            <h3 className="flex items-center gap-2 px-3 pb-1 text-xs font-semibold text-near-ink">
              <CalendarClock className="size-3.5" />
              {t("needsClosing")}
              <span className="font-chrome rounded-full bg-soft-kraft px-1.5 text-[11px] leading-[18px] text-soft-ink tabular">
                {interviews.unclosed.total}
              </span>
            </h3>
            <p className="px-3 pb-1 text-xs text-soft-ink">{t("needsClosingHint")}</p>
            <ul className="flex flex-col gap-0.5">
              {interviews.unclosed.items.map((iv) => (
                <li key={iv.id}>
                  <Link
                    href={`/dashboard/candidates/${iv.candidateId}` as Route}
                    className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{iv.candidate}</p>
                      <p className="truncate text-xs text-soft-ink">
                        {iv.job} · {iv.label}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-soft-ink">
                      {new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: interviews.timeZone }).format(new Date(iv.scheduledAt))}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {scheduling && scheduling.total > 0 ? (
          <section aria-label={t("needsScheduling")} className="mt-3 border-t border-hairline pt-3">
            <h3 className="flex items-center gap-2 px-3 pb-1 text-xs font-semibold text-near-ink">
              <CalendarPlus className="size-3.5" />
              {t("needsScheduling")}
              <span className="font-chrome rounded-full bg-soft-kraft px-1.5 text-[11px] leading-[18px] text-soft-ink tabular">
                {scheduling.total}
              </span>
            </h3>
            <ul className="flex flex-col gap-0.5">
              {scheduling.items.map((c) => (
                <li key={c.applicationId}>
                  <Link
                    href={`/dashboard/candidates/${c.candidateId}` as Route}
                    className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{c.name}</p>
                      <p className="truncate text-xs text-soft-ink">
                        {c.job} · {c.stage}
                      </p>
                    </div>
                    <Badge variant={c.ageDays > 3 ? "warning" : "neutral"} dot={false} className="shrink-0">
                      {c.ageDays <= 0 ? t("today") : t("days", { count: c.ageDays })}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Tile>
  );
}
