import { notFound } from "next/navigation";

import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { updateJobAction } from "@/features/jobs/actions";
import { getDashboardJob, listWorkspaceDepartments } from "@/features/jobs/data";
import { getCareerPageData } from "@/features/career-page/data";
import {
  listJobHiringTeam,
  listWorkspaceMembers,
} from "@/features/jobs/hiring-team-data";
import { JobForm } from "@/features/jobs/JobForm";
import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { getPublicBoardBase } from "@/lib/public-urls";
import { careerPreviewMessages } from "@/features/career-page/preview-messages";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isAiUsable } from "@/lib/ai/availability-shared";
import { countCandidatePool } from "@/features/matching/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceTimeZoneForJobs } from "@/features/jobs/data";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

type DashboardJobPageProps = {
  params: Promise<{
    jobId: string;
  }>;
};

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
  const { organization: workspace } = await getWorkspaceContext();
  const [
    departments,
    hiringTeam,
    workspaceMembers,
    aiStatus,
    candidatePoolCount,
    careerPageData,
    canPublish,
    workspaceTimeZone,
    hiringCompliance,
  ] = await Promise.all([
    listWorkspaceDepartments(),
    listJobHiringTeam(jobId),
    listWorkspaceMembers(),
    getWorkspaceAiStatus(workspace.id),
    countCandidatePool(workspace.id),
    getCareerPageData(workspace.slug),
    can("jobs:publish"),
    getWorkspaceTimeZoneForJobs(workspace.id),
    getWorkspaceHiringCompliance(workspace.id),
  ]);
  const { job } = result;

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
    />
  );
}
