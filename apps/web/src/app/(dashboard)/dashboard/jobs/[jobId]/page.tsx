import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/PageHeader";
import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { LinkTabs } from "@/components/ui/tabs";
import { getJobApprovalSummary, listEligibleApprovers } from "@/features/jobs/approval";
import { getDashboardJob } from "@/features/jobs/data";
import { listJobHiringTeam, listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { JobActionsMenu } from "@/features/jobs/JobActionsMenu";
import { JobApplicationsTab } from "@/features/jobs/JobApplicationsTab";
import { JobApprovalPanel } from "@/features/jobs/JobApprovalPanel";
import { JobDetailsSummary } from "@/features/jobs/JobDetailsSummary";
import { JobHiringTeam } from "@/features/jobs/JobHiringTeam";
import {
  JobOverviewActivity,
  JobOverviewInterviews,
  JobOverviewPipeline,
  JobOverviewTeam,
} from "@/features/jobs/JobOverviewCards";
import { JobPublishedDialog } from "@/features/jobs/JobPublishedDialog";
import { JobShareButton } from "@/features/jobs/JobShareButton";
import { JobPublishButton } from "@/features/jobs/JobStatusActions";
import {
  getJobOverviewCounts,
  getJobStageBreakdown,
  listJobRecentActivity,
} from "@/features/jobs/overview";
import { listUpcomingInterviews } from "@/features/interviews/data";
import { listOffersInbox } from "@/features/offers/inbox";
import { OffersInboxList } from "@/features/offers/OffersInboxList";
import { getPipelineData, getPipelineSummary } from "@/features/pipeline/data";
import { StageEditorTrigger } from "@/features/pipeline/stage-editor/StageEditorTrigger";
import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { roleIsAllPowerful } from "@/features/workspaces/permissions";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { daysSince, formatShort } from "@/lib/date";
import { enumLabels } from "@/lib/enum-labels";
import { getPublicBoardLinks } from "@/lib/public-urls";

export const dynamic = "force-dynamic";

const TABS = ["applications", "pipeline", "offers", "details", "team", "activity"] as const;
type JobTab = (typeof TABS)[number];

type JobOverviewPageProps = {
  params: Promise<{ jobId: string }>;
  searchParams?: Promise<{ published?: string; tab?: string }>;
};

/**
 * One job: its status and the next thing to do in the header (every job
 * action lives there or in its ⋯ menu), the numbers that matter as tiles, and
 * tabs for its applications, pipeline, offers, details, hiring team and
 * activity. Each part is loaded only for a viewer who holds the permission
 * behind it, and every reader applies the caller's job scope itself.
 */
export default async function JobOverviewPage({ params, searchParams }: JobOverviewPageProps) {
  await requirePagePermission("jobs:view");
  const t = await getTranslations("jobs.overview");
  const tStatus = await getTranslations("jobs.status");
  const tReasons = await getTranslations("jobs.lifecycle.reasons");
  const labels = enumLabels(await getTranslations("labels.enums"));
  const locale = await getLocale();
  const { jobId } = await params;
  const query = (await searchParams) ?? {};
  const justPublished = query.published === "1";

  const result = await getDashboardJob(jobId);
  if (!result) notFound();
  const { job } = result;

  const { organization: workspace, user, roleKey } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const has = (permission: Parameters<typeof actorHasPermission>[1]) => actorHasPermission(actor, permission);
  const canSeeCandidates = has("candidates:view");
  const canSeeInterviews = has("interviews:manage") || has("interviews:feedback");
  const canSeeOffers = has("offers:manage") || has("offers:decide") || has("offers:approve");

  const available: JobTab[] = TABS.filter((tab) => {
    if (tab === "applications" || tab === "pipeline" || tab === "activity") return canSeeCandidates;
    if (tab === "offers") return canSeeOffers;
    return true;
  });
  const activeTab: JobTab = available.includes(query.tab as JobTab)
    ? (query.tab as JobTab)
    : (available[0] ?? "details");

  const [
    counts,
    pipelineSummary,
    offerInbox,
    hiringTeam,
    approval,
    canEdit,
    canPublish,
    canCreate,
    canDelete,
    canReject,
    canApprove,
    canManageTeam,
  ] = await Promise.all([
    getJobOverviewCounts(jobId),
    canSeeCandidates ? getPipelineSummary(jobId) : null,
    canSeeOffers ? listOffersInbox({ jobId, openOnly: true, pageSize: 20 }) : null,
    listJobHiringTeam(jobId),
    getJobApprovalSummary(jobId),
    can("jobs:edit"),
    can("jobs:publish"),
    can("jobs:create"),
    can("jobs:delete"),
    can("candidates:reject"),
    can("jobs:approve"),
    can("hiring_team:manage"),
  ]);
  const approvers =
    canEdit && job.status === "draft" ? await listEligibleApprovers(workspace.id, job, user.id) : [];

  const hired = counts?.hired ?? 0;
  const active = counts?.active ?? 0;
  const stalled = pipelineSummary?.stalledCandidates ?? 0;
  const boardLinks = await getPublicBoardLinks(workspace.slug);
  const publicUrl = boardLinks.jobUrl(job.slug);
  const openSince = job.publishedAt ?? job.createdAt;
  const daysOpen = daysSince(openSince);
  const tabHref = (tab: JobTab) =>
    (tab === available[0] ? `/dashboard/jobs/${job.id}` : `/dashboard/jobs/${job.id}?tab=${tab}`) as Route;

  // Only the open tab's data is read.
  const [pipeline, stages, interviews, activity, workspaceMembers] = await Promise.all([
    activeTab === "applications" ? getPipelineData(job.id) : null,
    activeTab === "pipeline" ? getJobStageBreakdown(jobId) : null,
    activeTab === "pipeline" && canSeeInterviews
      ? listUpcomingInterviews(has("interviews:manage") ? "all" : "mine", { jobId })
      : [],
    activeTab === "activity" ? listJobRecentActivity(jobId, 30) : null,
    activeTab === "team" && (canEdit || canManageTeam) ? listWorkspaceMembers() : null,
  ]);
  const ready = pipeline?.kind === "ready" && pipeline.selectedJob.id === job.id ? pipeline : null;

  const tabLabel: Record<JobTab, string> = {
    applications: t("tabs.applications"),
    pipeline: t("tabs.pipeline"),
    offers: t("tabs.offers"),
    details: t("tabs.details"),
    team: t("tabs.team"),
    activity: t("tabs.activity"),
  };
  const tabCount: Partial<Record<JobTab, number>> = {
    applications: counts?.applications,
    offers: offerInbox?.total,
    team: hiringTeam.length,
  };

  return (
    <div className="space-y-5">
      {justPublished ? <JobPublishedDialog jobTitle={job.title} /> : null}

      <PageHeader
        back={{ href: "/dashboard/jobs", label: t("backToJobs") }}
        title={job.title}
        status={<JobStatusBadge status={job.status} />}
        meta={[
          ...labels.jobMeta(job),
          t("createdOn", { date: formatShort(job.createdAt, locale) }),
          job.status === "closed" && job.closedReason
            ? tStatus("closedBecause", { reason: tReasons(job.closedReason as never) })
            : null,
        ]}
        actions={
          <>
            {job.status === "open" ? (
              <JobShareButton url={publicUrl} title={job.title} workspaceSlug={workspace.slug} slug={job.slug} />
            ) : null}
            {canEdit ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/dashboard/jobs/${job.id}/edit` as Route}>{t("edit")}</Link>
              </Button>
            ) : null}
            {job.status === "open" && canSeeCandidates ? (
              <Button asChild size="sm">
                <Link href={`/dashboard/pipeline?jobId=${job.id}` as Route}>{t("openPipeline")}</Link>
              </Button>
            ) : (
              <JobPublishButton
                job={job}
                canPublish={canPublish}
                hasPendingApproval={Boolean(approval.pending)}
              />
            )}
            <JobActionsMenu
              jobId={job.id}
              slug={job.slug}
              jobTitle={job.title}
              status={job.status}
              boardBase={boardLinks.base}
              activeApplications={active}
              permissions={{ canEdit, canCreate, canDelete, canReject }}
              redirectAfterTrash
              variant="header"
            />
          </>
        }
      />

      {job.status === "draft" || approval.pending ? (
        <JobApprovalPanel
            jobId={job.id}
            jobTitle={job.title}
            jobStatus={job.status}
            pending={approval.pending}
            last={approval.last}
            approvers={approvers}
            viewerId={user.id}
            canRequest={canEdit}
            canDecide={canApprove}
            isOversight={roleIsAllPowerful(roleKey)}
          />
      ) : null}

      <StatTileRow label={t("summary")}>
        <StatTile
          size="compact"
          label={t("hired")}
          value={`${hired}/${job.openings}`}
          muted={hired === 0}
          hint={<HireProgress hired={hired} openings={job.openings} label={t("hiredHint", { hired, openings: job.openings })} />}
        />
        <StatTile
          size="compact"
          label={t("activeCandidates")}
          value={active}
          muted={active === 0}
          hint={
            counts && counts.newThisWeek > 0
              ? t("newThisWeek", { count: counts.newThisWeek })
              : t("totalApplications", { count: counts?.applications ?? 0 })
          }
        />
        <StatTile
          size="compact"
          label={job.status === "open" ? t("timeOpen") : t("timeSinceCreated")}
          value={t("days", { count: daysOpen })}
          hint={t("since", { date: formatShort(openSince, locale) })}
        />
        {canSeeCandidates ? (
          <StatTile size="compact" label={t("stalled")} value={stalled} muted={stalled === 0} hint={t("stalledHint")} />
        ) : null}
        {offerInbox ? (
          <StatTile
            size="compact"
          label={t("openOffers")}
            value={offerInbox.total}
            muted={offerInbox.total === 0}
            hint={t("openOffersHint")}
          />
        ) : null}
      </StatTileRow>

      <LinkTabs
        aria-label={t("tabsLabel")}
        items={available.map((tab) => ({
          href: tabHref(tab),
          label: tabLabel[tab],
          count: tabCount[tab],
          active: tab === activeTab,
        }))}
      />

      {activeTab === "applications" ? (
        ready ? (
          <JobApplicationsTab jobId={job.id} stages={ready.stages} applications={ready.applications} />
        ) : (
          <EmptyState variant="inline" title={t("noApplications")} />
        )
      ) : null}

      {activeTab === "pipeline" && stages ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <JobOverviewPipeline
            jobId={job.id}
            stages={stages}
            stalled={pipelineSummary ? pipelineSummary.stalledCandidates : null}
            action={
              canEdit ? <StageEditorTrigger jobId={job.id} jobTitle={job.title} /> : null
            }
          />
          {canSeeInterviews ? <JobOverviewInterviews interviews={interviews.slice(0, 8)} /> : null}
        </div>
      ) : null}

      {activeTab === "offers" && offerInbox ? (
        offerInbox.items.length > 0 ? (
          <OffersInboxList items={offerInbox.items} showJob={false} />
        ) : (
          <EmptyState variant="inline" title={t("noOpenOffers")} />
        )
      ) : null}

      {activeTab === "details" ? <JobDetailsSummary job={job} canEdit={canEdit} /> : null}

      {activeTab === "team" ? (
        workspaceMembers ? (
          <Card className="p-5">
            <JobHiringTeam jobId={job.id} team={hiringTeam} members={workspaceMembers} />
          </Card>
        ) : (
          <JobOverviewTeam jobId={job.id} team={hiringTeam} canManage={false} />
        )
      ) : null}

      {activeTab === "activity" && activity ? <JobOverviewActivity items={activity} /> : null}
    </div>
  );
}

/** "1 of 3 filled" with a thin bar under it. */
function HireProgress({ hired, openings, label }: { hired: number; openings: number; label: string }) {
  const share = openings > 0 ? Math.min(1, hired / openings) : 0;
  return (
    <span className="flex flex-col gap-1.5">
      <span>{label}</span>
      <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-full bg-lime-wash">
        <span className="block h-full rounded-full bg-success-olive" style={{ width: `${share * 100}%` }} />
      </span>
    </span>
  );
}
