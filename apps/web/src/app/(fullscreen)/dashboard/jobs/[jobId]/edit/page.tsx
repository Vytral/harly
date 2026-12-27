import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";

import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/button";
import { updateJobAction } from "@/features/jobs/actions";
import { getDashboardJob, listWorkspaceDepartments } from "@/features/jobs/data";
import { getJobOverviewCounts } from "@/features/jobs/overview";
import { getCareerPageData } from "@/features/career-page/data";
import {
  listJobHiringTeam,
  listWorkspaceMembers,
} from "@/features/jobs/hiring-team-data";
import { JobForm } from "@/features/jobs/JobForm";
import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { getPublicBoardBase, getPublicBoardLinks } from "@/lib/public-urls";
import { careerPreviewMessages } from "@/features/career-page/preview-messages";
import { JobActionsMenu } from "@/features/jobs/JobActionsMenu";
import { JobShareButton } from "@/features/jobs/JobShareButton";
import { JobStatusActions } from "@/features/jobs/JobStatusActions";
import { StageEditorTrigger } from "@/features/pipeline/stage-editor/StageEditorTrigger";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isAiUsable } from "@/lib/ai/availability-shared";
import { countCandidatePool } from "@/features/matching/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { roleIsAllPowerful } from "@/features/workspaces/permissions";
import { JobApprovalPanel } from "@/features/jobs/JobApprovalPanel";
import {
  getJobApprovalSummary,
  listEligibleApprovers,
} from "@/features/jobs/approval";
import { getWorkspaceTimeZoneForJobs } from "@/features/jobs/data";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { recordTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type DashboardJobPageProps = {
  params: Promise<{
    jobId: string;
  }>;
};

export async function generateMetadata({ params }: { params: Promise<{ jobId: string }> }): Promise<Metadata> {
  const { jobId } = await params;
  return recordTitle("pages.titles.editJob", async () =>
    (await can("jobs:view")) ? (await getDashboardJob(jobId))?.job.title : null);
}

export default async function DashboardJobEditPage({
  params,
}: DashboardJobPageProps) {
  const t = await getTranslations("jobs.form");
  await requirePagePermission("jobs:view");
  const { jobId } = await params;
  // Resolve the job first. getDashboardJob applies the caller's job scope, so a
  // job outside it is not found and nothing job-specific (such as its hiring
  // team) is loaded for it.
  const result = await getDashboardJob(jobId);
  if (!result) {
    notFound();
  }
  const { organization: workspace, user, roleKey } = await getWorkspaceContext();
  const [
    departments,
    hiringTeam,
    workspaceMembers,
    aiStatus,
    candidatePoolCount,
    careerPageData,
    canEditJobs,
    counts,
    canPublish,
    canCreate,
    canDelete,
    canReject,
    canApprove,
    approval,
    workspaceTimeZone,
    hiringCompliance,
  ] = await Promise.all([
      listWorkspaceDepartments(),
      listJobHiringTeam(jobId),
      listWorkspaceMembers(),
      getWorkspaceAiStatus(workspace.id),
      countCandidatePool(workspace.id),
      getCareerPageData(workspace.slug),
      can("jobs:edit"),
      getJobOverviewCounts(jobId),
      can("jobs:publish"),
      can("jobs:create"),
      can("jobs:delete"),
      can("candidates:reject"),
      can("jobs:approve"),
      getJobApprovalSummary(jobId),
      getWorkspaceTimeZoneForJobs(workspace.id),
      getWorkspaceHiringCompliance(workspace.id),
    ]);
  const approvers =
    canEditJobs && result.job.status === "draft"
      ? await listEligibleApprovers(workspace.id, result.job, user.id)
      : [];

  const { job } = result;
  // Canonical public job details (overview), never the apply form.
  const publicUrl = (await getPublicBoardLinks(workspace.slug)).jobUrl(job.slug);

  return (
    <JobForm
      action={updateJobAction}
      job={job}
      submitLabel={t("saveChanges")}
      workspaceTimeZone={workspaceTimeZone}
      canPublish={canPublish}
      departments={departments}
      hiringTeam={hiringTeam}
      workspaceMembers={workspaceMembers}
      aiConfigured={isAiUsable(aiStatus)}
      candidatePoolCount={candidatePoolCount}
      eyebrow={t("jobDetail")}
      statusBadge={<JobStatusBadge status={job.status} />}
      previewWorkspace={careerPageData?.workspace ?? null}
      previewConfig={careerPageData?.config ?? null}
      previewBoardBase={await getPublicBoardBase(workspace.slug)}
      hiringCompliance={hiringCompliance}
      previewMessages={careerPageData ? careerPreviewMessages(careerPageData.config.language) : undefined}
      headerActions={
        <JobActionsMenu
          jobId={job.id}
          slug={job.slug}
          jobTitle={job.title}
          status={job.status}
          boardBase={await getPublicBoardBase(workspace.slug)}
          activeApplications={counts?.active ?? 0}
          permissions={{ canEdit: canEditJobs, canCreate, canDelete, canReject }}
          redirectAfterTrash
        />
      }
      // Rendered twice (rail + mobile popover), so the children carry keys.
      railActions={
        <>
          {job.status === "open" ? (
            <Button key="view" asChild variant="outline" size="sm" className="w-full justify-start">
              <a href={publicUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="size-4" />
                {t("viewJob")}
              </a>
            </Button>
          ) : null}
          {job.status === "open" ? (
            <JobShareButton
              key="share"
              url={publicUrl}
              title={job.title}
              workspaceSlug={workspace.slug}
              slug={job.slug}
            />
          ) : null}
          <JobStatusActions
            key="status"
            job={job}
            canPublish={canPublish}
            canEdit={canEditJobs}
            canReject={canReject}
            hasPendingApproval={Boolean(approval.pending)}
            activeApplications={counts?.active ?? 0}
          />
          <JobApprovalPanel
            key="approval"
            jobId={job.id}
            jobTitle={job.title}
            jobStatus={job.status}
            pending={approval.pending}
            last={approval.last}
            approvers={approvers}
            viewerId={user.id}
            canRequest={canEditJobs}
            canDecide={canApprove}
            isOversight={roleIsAllPowerful(roleKey)}
          />
          {canEditJobs ? (
            <StageEditorTrigger
              key="stages"
              jobId={job.id}
              jobTitle={job.title}
              className="w-full justify-start"
            />
          ) : null}
        </>
      }
    />
  );
}
