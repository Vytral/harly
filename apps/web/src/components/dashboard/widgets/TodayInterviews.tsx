import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import { CalendarCheck2, CalendarClock, CalendarPlus, ExternalLink } from "lucide-react";

import { UserAvatar } from "@/components/ui/UserAvatar";
import { stageLabel } from "@/features/pipeline/stage-label";
import type { InterviewsToSchedule, TodayInterviews as TodayInterviewsData } from "@/features/dashboard/widgets";
import { StatusPill } from "@/components/ui/status-pill";
import { CardHeader } from "@/components/ui/card";
import { Tile, TileLink, TileMoreLink } from "./primitives";

/** Google Calendar's day view for a `YYYY-MM-DD` date (no per-event deep link is stored). */
function googleDayUrl(date: string) {
  return `https://calendar.google.com/calendar/r/day/${date.replaceAll("-", "/")}`;
}

/** Waiting longer than this needs a nudge (warning tone). */
const LATE_AFTER_DAYS = 3;

/**
 * The interview work of the day, each interview listed once: the rest of
 * today's schedule, the ones that ended without an outcome, and (for people
 * who can book interviews) interview-stage candidates with nothing scheduled.
 * Rows open the candidate. Empty parts are left out; when all three are empty
 * Home folds the card into one line instead.
 */
export function TodayInterviews({
  interviews,
  scheduling,
  className,
}: {
  interviews: TodayInterviewsData;
  scheduling: InterviewsToSchedule | null;
  className?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("shell.todayInterviews");
  const tStages = useTranslations("labels.pipeline.stages");
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const dayFmt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const { date, upcoming } = interviews;
  const calendarHref = (date ? `/dashboard/calendars?date=${date}` : "/dashboard/calendars") as Route;

  return (
    <Tile className={className}>
      <CardHeader
        className="pt-5"
        icon={CalendarClock}
        title={t("cardTitle")}
        count={upcoming.total}
        action={<TileLink href={calendarHref}>{interviews.mine ? t("myCalendar") : t("calendar")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        {upcoming.items.length > 0 ? (
          <ul className="flex flex-col gap-0.5">
            {upcoming.items.map((iv) => (
              <li
                key={iv.id}
                className="flex items-center gap-3 rounded-[var(--radius-md)] pr-3 transition-colors hover:bg-row-wash"
              >
                <Link
                  href={`/dashboard/candidates/${iv.candidateId}` as Route}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-md)] py-2.5 pl-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <span className="w-16 shrink-0 self-start pt-1 text-caption font-medium tabular-nums text-near-ink">
                    {timeFmt.format(new Date(iv.scheduledAt))}
                  </span>
                  <UserAvatar
                    name={iv.candidate}
                    src={iv.candidateAvatarUrl}
                    fallbackSrcs={iv.candidateAvatarFallbackSrcs}
                    size="sm"
                    className="self-start"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-medium text-near-ink">{iv.candidate}</p>
                    <p className="truncate text-caption text-soft-ink">
                      {iv.job} · {iv.label}
                    </p>
                    {iv.interviewer ? (
                      <p className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-soft-ink">
                        <UserAvatar
                          name={iv.interviewer}
                          src={iv.interviewerImage}
                          size="sm"
                          className="size-[18px] text-[8px]"
                        />
                        <span className="sr-only">{t("interviewer")}: </span>
                        <span className="truncate">{iv.interviewer}</span>
                      </p>
                    ) : null}
                  </div>
                </Link>
                {iv.inGoogleCalendar && date ? (
                  <a
                    href={googleDayUrl(date)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 rounded-sm text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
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
          <p className="px-3 py-2 text-small text-soft-ink">{t("noMoreToday")}</p>
        )}
        {upcoming.total > upcoming.items.length ? (
          <TileMoreLink href={calendarHref}>
            {t("more", { count: upcoming.total - upcoming.items.length })}
          </TileMoreLink>
        ) : null}

        {interviews.unclosed.total > 0 ? (
          <section aria-labelledby="home-needs-outcome" className="mt-3 border-t border-hairline pt-3">
            <SectionHeading id="home-needs-outcome" icon={CalendarCheck2} count={interviews.unclosed.total}>
              {t("needsOutcome")}
            </SectionHeading>
            <ul className="flex flex-col gap-0.5">
              {interviews.unclosed.items.map((iv) => (
                <li key={iv.id}>
                  <Link
                    href={`/dashboard/candidates/${iv.candidateId}` as Route}
                    className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    <UserAvatar
                      name={iv.candidate}
                      src={iv.candidateAvatarUrl}
                      fallbackSrcs={iv.candidateAvatarFallbackSrcs}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-near-ink">{iv.candidate}</p>
                      <p className="truncate text-caption text-soft-ink">
                        {iv.job} · {iv.label}
                      </p>
                    </div>
                    <span className="shrink-0 text-caption tabular-nums text-soft-ink">
                      {t("ended", { date: dayFmt.format(new Date(iv.scheduledAt)) })}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {scheduling && scheduling.total > 0 ? (
          <section aria-labelledby="home-needs-scheduling" className="mt-3 border-t border-hairline pt-3">
            <SectionHeading id="home-needs-scheduling" icon={CalendarPlus} count={scheduling.total}>
              {t("needsScheduling")}
            </SectionHeading>
            <ul className="flex flex-col gap-0.5">
              {scheduling.items.map((c) => (
                <li key={c.applicationId}>
                  <Link
                    href={`/dashboard/candidates/${c.candidateId}` as Route}
                    className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    <UserAvatar name={c.name} src={c.avatarUrl} fallbackSrcs={c.avatarFallbackSrcs} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-near-ink">{c.name}</p>
                      <p className="truncate text-caption text-soft-ink">
                        {c.job} · {stageLabel(c.stage, tStages)}
                      </p>
                    </div>
                    <StatusPill tone={c.ageDays > LATE_AFTER_DAYS ? "warning" : "neutral"} dot={false} className="shrink-0">
                      {c.ageDays <= 0 ? t("today") : t("days", { count: c.ageDays })}
                    </StatusPill>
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

function SectionHeading({
  id,
  icon: Icon,
  count,
  children,
}: {
  id: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <h3 id={id} className="flex items-center gap-2 px-3 pb-1 text-small font-semibold text-near-ink">
      <Icon className="size-3.5 text-soft-ink" strokeWidth={1.8} aria-hidden="true" />
      {children}
      <span className="rounded-full bg-soft-kraft px-1.5 text-micro leading-[18px] font-medium tabular-nums text-soft-ink">
        {count}
      </span>
    </h3>
  );
}
