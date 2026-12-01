import Link from "next/link";
import type { Route } from "next";
import { Activity, ArrowRight, CalendarClock, KanbanSquare, UsersRound } from "lucide-react";
import { useTranslations } from "next-intl";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { interviewTypeLabel, type UpcomingInterviewItem } from "@/features/interviews/shared";
import { stageLabel } from "@/features/pipeline/stage-label";
import { RelativeTime, ShortDate, ShortTime } from "@/lib/date-hydration";

import type { HiringTeamMember } from "./hiring-team-data";
import type { JobActivityItem, JobOverviewStage } from "./overview";

function CardLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href as Route}
      className="inline-flex items-center gap-1 text-small font-medium text-near-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {children}
      <ArrowRight className="size-3.5" />
    </Link>
  );
}

/** Where the job's active candidates are, stage by stage. Each row opens that job's pipeline. */
export function JobOverviewPipeline({
  jobId,
  stages,
  stalled,
  action,
}: {
  jobId: string;
  stages: JobOverviewStage[];
  /** Active applications past their stage's SLA; null when not known. */
  stalled: number | null;
  /** Extra header action (e.g. edit the stages). */
  action?: React.ReactNode;
}) {
  const tPipeline = useTranslations("jobs.overview.pipeline");
  const tStages = useTranslations("labels.pipeline.stages");
  const max = Math.max(1, ...stages.map((stage) => stage.count));
  const total = stages.reduce((sum, stage) => sum + stage.count, 0);

  return (
    <Card className="gap-3 py-4">
      <CardHeader
        icon={KanbanSquare}
        title={tPipeline("title")}
        action={
          <div className="flex items-center gap-3">
            {action}
            <CardLink href={`/dashboard/pipeline?jobId=${jobId}`}>{tPipeline("open")}</CardLink>
          </div>
        }
      />
      <CardContent className="space-y-3 px-5">
        {total === 0 ? (
          <p className="text-small text-soft-ink">{tPipeline("empty")}</p>
        ) : (
          <ul className="space-y-2">
            {stages.map((stage) => (
              <li key={stage.id} className="grid grid-cols-[minmax(0,10rem)_1fr_2rem] items-center gap-3 text-small">
                <span className="truncate text-near-ink" title={stageLabel(stage.name, (key) => tStages(key))}>
                  {stageLabel(stage.name, (key) => tStages(key))}
                </span>
                <span className="h-2 overflow-hidden rounded-full bg-lime-wash" aria-hidden="true">
                  <span
                    className="block h-full rounded-full bg-chartreuse-signal"
                    style={{ width: `${(stage.count / max) * 100}%` }}
                  />
                </span>
                <span className="text-right font-medium tabular-nums text-near-ink">{stage.count}</span>
              </li>
            ))}
          </ul>
        )}
        {stalled !== null && stalled > 0 ? (
          <p className="text-caption font-medium text-warning-ink">{tPipeline("stalled", { count: stalled })}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function JobOverviewInterviews({ interviews }: { interviews: UpcomingInterviewItem[] }) {
  const tInterviews = useTranslations("jobs.overview.interviews");
  const tLabels = useTranslations("labels.interviews");
  return (
    <Card className="gap-3 py-4">
      <CardHeader
        icon={CalendarClock}
        title={tInterviews("title")}
        action={<CardLink href="/dashboard/calendars">{tInterviews("calendar")}</CardLink>}
      />
      <CardContent className="px-5">
        {interviews.length === 0 ? (
          <p className="text-small text-soft-ink">{tInterviews("empty")}</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {interviews.map((interview) => (
              <li key={interview.id} className="flex items-center justify-between gap-3 py-2.5 text-small">
                <div className="flex min-w-0 items-center gap-2.5">
                  <UserAvatar name={interview.candidateName} src={interview.candidateAvatarUrl} size="sm" />
                  <div className="min-w-0">
                  <Link
                    href={`/dashboard/candidates/${interview.candidateId}?application=${interview.applicationId}` as Route}
                    className="block truncate font-medium text-near-ink hover:underline"
                  >
                    {interview.candidateName}
                  </Link>
                  <p className="truncate text-soft-ink">{interviewTypeLabel(interview.type, tLabels)}</p>
                  </div>
                </div>
                <p className="shrink-0 text-right tabular-nums text-soft-ink">
                  <ShortDate value={interview.scheduledAt} /> · <ShortTime value={interview.scheduledAt} />
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function JobOverviewActivity({ items }: { items: JobActivityItem[] }) {
  const tActivity = useTranslations("jobs.overview.activity");
  const tStages = useTranslations("labels.pipeline.stages");

  function label(item: JobActivityItem): string {
    switch (item.type) {
      case "application.created":
        return tActivity("applied", { name: item.candidateName });
      case "stage.changed":
        return item.stageName
          ? tActivity("moved", { name: item.candidateName, stage: stageLabel(item.stageName, (key) => tStages(key)) })
          : tActivity("movedAnother", { name: item.candidateName });
      case "application.hired":
        return tActivity("hired", { name: item.candidateName });
      case "application.rejected":
        return tActivity("rejected", { name: item.candidateName });
      default:
        return item.candidateName;
    }
  }

  return (
    <Card className="gap-3 py-4">
      <CardHeader icon={Activity} title={tActivity("title")} />
      <CardContent className="px-5">
        {items.length === 0 ? (
          <p className="text-small text-soft-ink">{tActivity("empty")}</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-small">
                <Link
                  href={`/dashboard/candidates/${item.candidateId}?application=${item.applicationId}` as Route}
                  className="flex min-w-0 items-center gap-2.5 text-near-ink hover:underline"
                >
                  <UserAvatar name={item.candidateName} src={item.candidateAvatarUrl} size="sm" />
                  <span className="truncate">{label(item)}</span>
                </Link>
                <span className="shrink-0 text-soft-ink">
                  <RelativeTime value={item.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function JobOverviewTeam({
  jobId,
  team,
  canManage,
}: {
  jobId: string;
  team: HiringTeamMember[];
  canManage: boolean;
}) {
  const tTeam = useTranslations("jobs.overview.team");
  const tRoles = useTranslations("jobs.hiringTeam");
  const roleLabel = { recruiter: tRoles("recruiter"), hiring_manager: tRoles("hiringManager"), interviewer: tRoles("interviewer") };
  return (
    <Card className="gap-3 py-4">
      <CardHeader
        icon={UsersRound}
        title={tTeam("title")}
        action={canManage ? <CardLink href={`/dashboard/jobs/${jobId}/edit#review`}>{tTeam("manage")}</CardLink> : undefined}
      />
      <CardContent className="px-5">
        {team.length === 0 ? (
          <p className="text-small text-soft-ink">{tTeam("empty")}</p>
        ) : (
          <ul className="space-y-2.5">
            {team.map((member) => (
              <li key={member.id} className="flex items-center gap-2.5">
                <UserAvatar name={member.name} src={member.image} size="sm" />
                <div className="min-w-0">
                  <p className="truncate text-small font-medium text-near-ink">{member.name}</p>
                  <p className="text-caption text-soft-ink">{roleLabel[member.role]}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
