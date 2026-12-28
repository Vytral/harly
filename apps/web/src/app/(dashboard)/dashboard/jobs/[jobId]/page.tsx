import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ClipboardList, ExternalLink, KanbanSquare, ListChecks, Pencil } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { StatTile } from "@/components/ui/stat-tile";
import { getJobApprovalSummary, listEligibleApprovers } from "@/features/jobs/approval";
import { getDashboardJob } from "@/features/jobs/data";
import { listJobHiringTeam } from "@/features/jobs/hiring-team-data";
import { FollowButton } from "@/features/comms/FollowButton";
import { getFollowState } from "@/features/comms/follow";
import { JobActionsMenu } from "@/features/jobs/JobActionsMenu";
import { JobApprovalPanel } from "@/features/jobs/JobApprovalPanel";
import { CriteriaPrompt } from "@/features/jobs/CriteriaPrompt";
import { shouldPromptForCriteria } from "@/features/jobs/criteria-prompt";
import { getCriteria } from "@/features/evaluations/criteria";
import {
  JobOverviewActivity,
  JobOverviewInterviews,
  JobOverviewPipeline,
  JobOverviewTeam,
} from "@/features/jobs/JobOverviewCards";
import { JobPublishedDialog } from "@/features/jobs/JobPublishedDialog";
import { JobShareButton } from "@/features/jobs/JobShareButton";
import { JobStatusActions } from "@/features/jobs/JobStatusActions";
import {
  getJobOverviewCounts,
  getJobStageBreakdown,
  listJobRecentActivity,
} from "@/features/jobs/overview";
import { listUpcomingInterviews } from "@/features/interviews/data";
import { listOffersInbox } from "@/features/offers/inbox";
import { OffersInboxList } from "@/features/offers/OffersInboxList";
import { getPipelineSummary } from "@/features/pipeline/data";
import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { roleIsAllPowerful } from "@/features/workspaces/permissions";
import { JobRuns } from "@/features/evaluations/ui/JobRuns";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { enumLabels } from "@/lib/enum-labels";
import { getPublicBoardLinks } from "@/lib/public-urls";
import type { Metadata } from "next";
import { recordTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type JobOverviewPageProps = {
  params: Promise<{ jobId: string }>;
  searchParams?: Promise<{ published?: string }>;
};

export async function generateMetadata({ params }: { params: Promise<{ jobId: string }> }): Promise<Metadata> {
  const { jobId } = await params;
  return recordTitle("pages.titles.job", async () =>
    (await can("jobs:view")) ? (await getDashboardJob(jobId))?.job.title : null);
}

/**
 * One job at a glance: its status and the next thing to do, how far the hiring
 * has got, who is in each stage, what is booked and open, and who is on the
 * team. The editor lives under `/edit`. Each section is loaded only for a
 * viewer who holds the permission behind it, and every reader applies the
 * caller's job scope itself.
 */
export default async function JobOverviewPage({ params, searchParams }: JobOverviewPageProps) {
  await requirePagePermission("jobs:view");
  const t = await getTranslations("jobs.overview");
  const labels = enumLabels(await getTranslations("labels.enums"));
  const { jobId } = await params;
  const justPublished = (await searchParams)?.published === "1";

  const result = await getDashboardJob(jobId);
  if (!result) notFound();
  const { job } = result;

  const { organization: workspace, user, roleKey } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const has = (permission: Parameters<typeof actorHasPermission>[1]) => actorHasPermission(actor, permission);
  const canSeeCandidates = has("candidates:view");
  const canSeeInterviews = has("interviews:manage") || has("interviews:feedback");
  const canSeeOffers = has("offers:manage") || has("offers:decide") || has("offers:approve");

  const [
    counts,
    stages,
    pipelineSummary,
    activity,
    interviews,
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
    getJobStageBreakdown(jobId),
    canSeeCandidates ? getPipelineSummary(jobId) : null,
    listJobRecentActivity(jobId),
    canSeeInterviews
      ? listUpcomingInterviews(has("interviews:manage") ? "all" : "mine", { jobId })
      : [],
    canSeeOffers ? listOffersInbox({ jobId, openOnly: true, pageSize: 5 }) : null,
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
  const follow = await getFollowState({ jobId: job.id });
  const approvers =
    canEdit && job.status === "draft" ? await listEligibleApprovers(workspace.id, job, user.id) : [];

  const hired = counts?.hired ?? 0;
  const active = counts?.active ?? 0;
  const boardLinks = await getPublicBoardLinks(workspace.slug);
  const publicUrl = boardLinks.jobUrl(job.slug);
  const subtitle = labels.jobMeta(job).join(" · ");

  const criteriaCheck = { status: job.status, publishedAt: job.publishedAt, canEdit };
  // Asked only when the answer could matter.
  const promptForCriteria =
    shouldPromptForCriteria({ ...criteriaCheck, hasCriteria: false }) &&
    (await getCriteria(job.id).then((state) => shouldPromptForCriteria({ ...criteriaCheck, hasCriteria: Boolean(state.published ?? state.draft) })));

  return (
    <div className="space-y-5">
      {justPublished ? <JobPublishedDialog jobTitle={job.title} /> : null}

      <div className="space-y-3">
        <Link
          href="/dashboard/jobs"
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <ArrowLeft className="size-3.5" />
          {t("backToJobs")}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="min-w-0 break-words font-display text-page text-near-ink">
                {job.title}
              </h1>
              <JobStatusBadge status={job.status} />
            </div>
            <p className="text-[13.5px] text-soft-ink">{subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FollowButton target={{ jobId: job.id }} initial={follow} />
            {canSeeCandidates ? (
              <Button asChild variant="outline">
                <Link href={`/dashboard/pipeline?jobId=${job.id}` as Route}>
                  <KanbanSquare className="size-4" />
                  {t("openPipeline")}
                </Link>
              </Button>
            ) : null}
            {canEdit ? (
              <Button asChild>
                <Link href={`/dashboard/jobs/${job.id}/edit` as Route}>
                  <Pencil className="size-4" />
                  {t("edit")}
                </Link>
              </Button>
            ) : null}
            <JobActionsMenu
              jobId={job.id}
              slug={job.slug}
              jobTitle={job.title}
              status={job.status}
              boardBase={boardLinks.base}
              activeApplications={active}
              permissions={{ canEdit, canCreate, canDelete, canReject }}
              redirectAfterTrash
            />
          </div>
        </div>
      </div>

      {promptForCriteria ? <CriteriaPrompt jobId={job.id} /> : null}

      <Card className="p-3">
        <section aria-label={t("summary")} className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <StatTile
            label={t("hired")}
            value={`${hired}/${job.openings}`}
            muted={hired === 0}
            hint={t("hiredHint", { hired, openings: job.openings })}
          />
          <StatTile
            label={t("activeCandidates")}
            value={active}
            muted={active === 0}
            hint={
              counts && counts.newThisWeek > 0
                ? t("newThisWeek", { count: counts.newThisWeek })
                : t("totalApplications", { count: counts?.applications ?? 0 })
            }
          />
          {canSeeCandidates ? (
            <StatTile
              label={t("stalled")}
              value={pipelineSummary?.stalledCandidates ?? 0}
              muted={!pipelineSummary?.stalledCandidates}
              hint={t("stalledHint")}
            />
          ) : null}
          {offerInbox ? (
            <StatTile
              label={t("openOffers")}
              value={offerInbox.total}
              muted={offerInbox.total === 0}
              hint={t("openOffersHint")}
            />
          ) : null}
        </section>
      </Card>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          {canSeeCandidates ? (
            <JobOverviewPipeline
              jobId={job.id}
              stages={stages}
              stalled={pipelineSummary ? pipelineSummary.stalledCandidates : null}
            />
          ) : null}
          {canSeeInterviews ? <JobOverviewInterviews interviews={interviews.slice(0, 5)} /> : null}
          {offerInbox ? (
            <section className="space-y-2" aria-labelledby="job-offers-heading">
              <div className="flex items-center justify-between px-1">
                <h2 id="job-offers-heading" className="text-[15px] font-semibold text-near-ink">
                  {t("offersTitle")}
                </h2>
                <Link
                  href={`/dashboard/offers?job=${job.id}` as Route}
                  className="text-[13px] font-medium text-near-ink underline-offset-4 hover:underline"
                >
                  {t("allOffers")}
                </Link>
              </div>
              {offerInbox.items.length > 0 ? (
                <OffersInboxList items={offerInbox.items} showJob={false} />
              ) : (
                <Card className="px-5 py-4 text-[13px] text-soft-ink">{t("noOpenOffers")}</Card>
              )}
            </section>
          ) : null}
          {canSeeCandidates ? <JobOverviewActivity items={activity} /> : null}
        </div>

        <aside className="min-w-0 space-y-5">
          <Card className="gap-3 p-4">
            <h2 className="text-[15px] font-semibold text-near-ink">{t("actions")}</h2>
            <div className="flex flex-col gap-1.5">
              {job.status === "open" ? (
                <>
                  <Button asChild variant="outline" size="sm" className="w-full justify-start">
                    <a href={publicUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="size-4" />
                      {t("viewPublic")}
                    </a>
                  </Button>
                  <JobShareButton url={publicUrl} title={job.title} workspaceSlug={workspace.slug} slug={job.slug} />
                </>
              ) : null}
              <Button asChild variant="outline" size="sm" className="w-full justify-start">
                <Link href={`/dashboard/jobs/${job.id}/criteria` as Route}>
                  <ListChecks className="size-4" />
                  {t("criteria")}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="w-full justify-start">
                <Link href={`/dashboard/jobs/${job.id}/interview-kits` as Route}>
                  <ClipboardList className="size-4" />
                  {t("interviewKits")}
                </Link>
              </Button>
              <JobStatusActions
                job={job}
                canPublish={canPublish}
                canEdit={canEdit}
                canReject={canReject}
                hasPendingApproval={Boolean(approval.pending)}
                activeApplications={active}
              />
            </div>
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
          </Card>
          <JobOverviewTeam jobId={job.id} team={hiringTeam} canManage={canEdit || canManageTeam} />
          <JobRuns jobId={job.id} canEdit={canEdit} applications={counts?.applications ?? 0} />
        </aside>
      </div>
    </div>
  );
}
