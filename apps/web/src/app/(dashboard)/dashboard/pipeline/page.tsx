import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/ui/empty-state";
import { PipelineBoard } from "@/features/pipeline/PipelineBoard";
import { JobCandidateRanking } from "@/features/pipeline/JobCandidateRanking";
import { PipelineJobSelect } from "@/features/pipeline/PipelineJobSelect";
import { PipelineList } from "@/features/pipeline/PipelineList";
import { PipelineSummaryCard } from "@/features/pipeline/PipelineSummaryCard";
import { PipelineViewToggle } from "@/features/pipeline/PipelineViewToggle";
import { SavedViewsMenu } from "@/features/saved-views/SavedViewsMenu";
import { listMySavedViews } from "@/features/saved-views/data";
import { StageEditorTrigger } from "@/features/pipeline/stage-editor/StageEditorTrigger";
import { getPipelineData, type PipelineData } from "@/features/pipeline/data";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type PipelineDataReady = Extract<PipelineData, { kind: "ready" }>;

type PipelinePageProps = {
  searchParams: Promise<{
    job?: string;
    jobId?: string;
    view?: string;
  }>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.pipeline");
}

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  await requirePagePermission("candidates:view");
  const t = await getTranslations("pages.dashboardPipeline.page");
  const { job, jobId, view: rawView } = await searchParams;
  const view = rawView === "board" ? "board" : "list";
  const { organization: workspace, user: currentUser } = await getWorkspaceContext();
  const [data, aiStatus, canEditJobs, canAssignOwner, savedViews] = await Promise.all([
    getPipelineData(jobId ?? job),
    getWorkspaceAiStatus(workspace.id),
    can("jobs:edit"),
    can("candidates:edit"),
    listMySavedViews("pipeline"),
  ]);

  if (data.kind === "empty") {
    return (
      <div className="space-y-4">
        <EmptyState
          title={t("noJobsTitle")}
          description={t("noJobsDescription")}
          action={{ href: "/dashboard/jobs/new", label: t("createJob") }}
        />
      </div>
    );
  }

  const toolbar = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Suspense>
        <PipelineJobSelect jobs={data.jobs} selectedJobId={data.selectedJob.id} />
      </Suspense>
      <div className="flex flex-wrap items-center gap-2">
        {canEditJobs ? (
          <StageEditorTrigger
            key={data.selectedJob.id}
            jobId={data.selectedJob.id}
            jobTitle={data.selectedJob.title}
          />
        ) : null}
        <SavedViewsMenu surface="pipeline" views={savedViews} />
        {data.stages.length > 0 ? (
          <PipelineViewToggle jobId={data.selectedJob.id} view={view} />
        ) : null}
      </div>
    </div>
  );

  if (data.stages.length === 0) {
    return (
      <div className="space-y-4">
        {toolbar}
        <EmptyState
          title={t("noStagesTitle")}
          description={t("noStagesDescription")}
        />
      </div>
    );
  }

  if (data.applications.length === 0) {
    return (
      <div className="space-y-4">
        {toolbar}
        <EmptyState
          title={t("noCandidatesTitle")}
          description={t("noCandidatesDescription")}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {toolbar}
      <Suspense fallback={null}>
        <PipelineSummaryCard jobId={data.selectedJob.id} />
      </Suspense>
      <JobCandidateRanking
        key={`ranking-${data.selectedJob.id}`}
        jobId={data.selectedJob.id}
        jobTitle={data.selectedJob.title}
        applications={data.applications}
        stages={data.stages}
        aiConfigured={
          aiStatus.enabled && aiStatus.hasApiKey && aiStatus.encryptionReady
        }
      />
      {view === "list" ? (
        <PipelineList
          key={`list-${data.selectedJob.id}`}
          stages={data.stages}
          applications={data.applications}
          currentUserId={currentUser.id}
          onHiringTeam={data.onHiringTeam}
          canAssignOwner={canAssignOwner}
        />
      ) : (
        <PipelineBoard
          key={pipelineBoardKey(data.selectedJob.id, data.stages, data.applications)}
          jobs={data.jobs}
          selectedJob={data.selectedJob}
          stages={data.stages}
          applications={data.applications}
          currentUserId={currentUser.id}
          onHiringTeam={data.onHiringTeam}
          canAssignOwner={canAssignOwner}
        />
      )}
    </div>
  );
}

function pipelineBoardKey(
  jobId: string,
  stages: PipelineDataReady["stages"],
  applications: PipelineDataReady["applications"],
) {
  const stageVersion = stages
    .map((stage) => `${stage.id}:${stage.order}:${stage.emailConfig.candidateUpdatesEnabled}:${stage.slaDays ?? ""}`)
    .join(",");
  const applicationVersion = applications
    .map(
      (application) =>
        `${application.id}:${application.currentStageId}:${application.pipelineOrder}:${application.status}:${application.lastStageMovedAt ?? ""}:${application.ownerId ?? ""}:${application.aiScore ?? ""}`,
    )
    .join(",");
  return `${jobId}:${stageVersion}:${applicationVersion}`;
}
