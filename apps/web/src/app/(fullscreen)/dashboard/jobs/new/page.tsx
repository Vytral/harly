import { createJobAction } from "@/features/jobs/actions";
import {
  getWorkspaceTimeZoneForJobs,
  listWorkspaceDepartments,
} from "@/features/jobs/data";
import { getCareerPageData } from "@/features/career-page/data";
import { JobForm } from "@/features/jobs/JobForm";
import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { getPublicBoardBase } from "@/lib/public-urls";
import { careerPreviewMessages } from "@/features/career-page/preview-messages";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isAiUsable } from "@/lib/ai/availability-shared";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.newJob");
}

export default async function NewJobPage() {
  await requirePagePermission("jobs:create");
  const t = await getTranslations("jobs.form");
  const { organization: workspace, user } = await getWorkspaceContext();
  const [departments, careerPageData, aiStatus, canPublish, workspaceTimeZone, canManageTeam, hiringCompliance] =
    await Promise.all([
      listWorkspaceDepartments(),
      getCareerPageData(workspace.slug),
      getWorkspaceAiStatus(workspace.id),
      can("jobs:publish"),
      getWorkspaceTimeZoneForJobs(workspace.id),
      can("hiring_team:manage"),
      getWorkspaceHiringCompliance(workspace.id),
    ]);
  const members = canManageTeam ? await listWorkspaceMembers() : [];

  return (
    <JobForm
      action={createJobAction}
      submitLabel={canPublish ? t("publish") : t("saveAsDraft")}
      canPublish={canPublish}
      workspaceTimeZone={workspaceTimeZone}
      departments={departments}
      aiConfigured={isAiUsable(aiStatus)}
      previewWorkspace={careerPageData?.workspace ?? null}
      previewConfig={careerPageData?.config ?? null}
      previewBoardBase={await getPublicBoardBase(workspace.slug)}
      hiringCompliance={hiringCompliance}
      previewMessages={careerPageData ? careerPreviewMessages(careerPageData.config.language) : undefined}
      newJobTeam={canManageTeam ? { members, currentUserId: user.id } : undefined}
    />
  );
}
