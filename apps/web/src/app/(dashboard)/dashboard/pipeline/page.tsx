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
import { getPipelineData } from "@/features/pipeline/data";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";
import { isAiUsable } from "@/lib/ai/availability-shared";

export const dynamic = "force-dynamic";

type PipelinePageProps = {
  /** `job`/`jobId`, `view`, `stage` (the list's tab) and the pipeline's filters. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.pipeline");
}

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  await requirePagePermission("candidates:view");
  const t = await getTranslations("pages.dashboardPipeline.page");
  const params = await searchParams;
  const one = (key: string) => [params[key]].flat()[0];
  const view = one("view") === "board" ? "board" : "list";
  const { organization: workspace } = await getWorkspaceContext();
  const [data, aiStatus, canEditJobs, canAssignOwner, canFollowUp, savedViews, canAskFeedback, canSchedule] = await Promise.all([
    getPipelineData(one("jobId") ?? one("job"), { search: params, view, stage: one("stage") }),
    getWorkspaceAiStatus(workspace.id),
    can("jobs:edit"),
    can("candidates:edit"),
    can("tasks:write"),
    listMySavedViews("pipeline"),
    can("collab:write"),
    can("interviews:manage"),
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
        <SavedViewsMenu surface="pipeline" views={savedViews} canShare={canAssignOwner} />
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

  if (data.jobTotal === 0) {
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
        counts={data.ranking}
        stages={data.stages}
        aiConfigured={
          isAiUsable(aiStatus)
        }
      />
      {view === "list" ? (
        <PipelineList
          key={`list-${data.selectedJob.id}`}
          jobId={data.selectedJob.id}
          workspaceId={workspace.id}
          stages={data.stages}
          page={data}
          canAssignOwner={canAssignOwner}
          canFollowUp={canFollowUp}
          canAskFeedback={canAskFeedback}
          canSchedule={canSchedule}
        />
      ) : (
        <PipelineBoard
          key={`board-${data.selectedJob.id}`}
          jobs={data.jobs}
          selectedJob={data.selectedJob}
          workspaceId={workspace.id}
          stages={data.stages}
          page={data}
          canAssignOwner={canAssignOwner}
          canAskFeedback={canAskFeedback}
        />
      )}
    </div>
  );
}
