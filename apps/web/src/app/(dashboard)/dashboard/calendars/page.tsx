import { getLocale } from "next-intl/server";

import { listInterviewsForRange } from "@/features/interviews/data";
import { CalendarBoard } from "@/features/interviews/CalendarBoard";
import { MyTodayList } from "@/features/interviews/MyTodayList";
import { listMyInterviewsToday } from "@/features/interviews/my-today";
import { personTimeZone } from "@/features/work/time-zone";
import { listJobOptions } from "@/features/jobs/data";
import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { CalendarTabs } from "@/features/scheduling/CalendarTabs";
import { InvitationsBoard } from "@/features/scheduling/InvitationsBoard";
import { listInvitations } from "@/features/scheduling/invitations";
import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

function parseMonthParam(raw: string | undefined): { year: number; month: number; param: string } {
  const now = new Date();
  const match = raw ? /^(\d{4})-(\d{2})$/.exec(raw) : null;
  const year = match ? Number(match[1]) : now.getFullYear();
  const month = match ? Number(match[2]) : now.getMonth() + 1;
  return { year, month, param: `${year}-${String(month).padStart(2, "0")}` };
}

/** `?date=YYYY-MM-DD`: a real calendar day, or null. */
function parseDateParam(raw: string | undefined): { year: number; month: number; day: number } | null {
  const match = raw ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(year, month - 1, day);
  const real =
    check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === day;
  return real ? { year, month, day } : null;
}

type CalendarsPageProps = {
  searchParams: Promise<{ month?: string; date?: string; view?: string; scope?: string; tab?: string }>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.calendar");
}

export default async function CalendarsPage({ searchParams }: CalendarsPageProps) {
  const context = await requireAnyPagePermission(["interviews:manage", "interviews:feedback"]);
  const { month: monthRaw, date: dateRaw, view: viewRaw, scope: scopeRaw, tab } = await searchParams;
  // `?date=` (Home's "Interviews today") wins over `?month=`: show that day's
  // month with the day selected.
  const focus = parseDateParam(dateRaw);
  const { year, month, param } = focus
    ? parseMonthParam(`${focus.year}-${String(focus.month).padStart(2, "0")}`)
    : parseMonthParam(monthRaw);

  const locale = await getLocale();
  const monthStart = new Date(year, month - 1, 1);
  // The grid's days are the browser's, not the server's. Load a window that
  // covers any browser's six-week grid (the server zone and the viewer's can
  // differ by up to a day either way); the board keeps what falls inside its grid.
  const rangeStart = new Date(Date.UTC(year, month - 1, 1) - 9 * 86_400_000);
  const rangeEnd = new Date(Date.UTC(year, month - 1, 1) + 50 * 86_400_000);

  // Someone who manages interviews sees the whole workspace and may switch to
  // their own; an interviewer only has their own interviews.
  const actor = await resolveSearchActor();
  const canSeeEveryone = actorHasPermission(actor, "interviews:manage");
  const scope = canSeeEveryone && scopeRaw !== "mine" ? "all" : "mine";

  // Invitations are for those who send them.
  if (tab === "today") {
    const timeZone = await personTimeZone(actor.workspaceId, actor.userId);
    return <MyTodayList timeZone={timeZone} interviews={await listMyInterviewsToday(actor, { timeZone })} />;
  }

  const invitations = canSeeEveryone
    ? await listInvitations({ workspaceId: context.organization.id, actorUserId: context.user.id })
    : null;
  const pending = invitations?.filter((row) =>
    ["waiting", "times_requested", "on_hold"].includes(row.state),
  ).length ?? 0;
  if (invitations && tab === "invitations") {
    return (
      <>
        <CalendarTabs active="invitations" count={pending} />
        <InvitationsBoard invitations={invitations} />
      </>
    );
  }

  const [interviews, jobs, members] = await Promise.all([
    listInterviewsForRange(rangeStart, rangeEnd, scope),
    listJobOptions(),
    listWorkspaceMembers(),
  ]);

  return (
    <>
    {invitations ? <CalendarTabs active="calendar" count={pending} /> : null}
    <CalendarBoard
      key={`${dateRaw ?? "month"}-${viewRaw ?? ""}-${scope}`}
      initialView={viewRaw === "week" ? "week" : "month"}
      scope={scope}
      canSeeEveryone={canSeeEveryone}
      focusDate={focus ? `${param}-${String(focus.day).padStart(2, "0")}` : null}
      monthParam={param}
      monthLabel={new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(monthStart)}
      interviews={interviews}
      jobOptions={jobs.map((j) => ({ value: j.id, label: j.title }))}
      interviewerOptions={members.map((m) => ({ value: m.userId, label: m.name }))}
    />
    </>
  );
}
