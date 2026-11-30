import { createJobAction } from "@/features/jobs/actions";
import {
  getWorkspaceTimeZoneForJobs,
  listWorkspaceDepartments,
} from "@/features/jobs/data";
import { getCareerPageData } from "@/features/career-page/data";
import { JobForm } from "@/features/jobs/JobForm";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isAiUsable } from "@/lib/ai/availability-shared";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function NewJobPage() {
  await requirePagePermission("jobs:create");
  const t = await getTranslations("jobs.form");
  const { organization: workspace } = await getWorkspaceContext();
  const [departments, careerPageData, aiStatus, canPublish, workspaceTimeZone] =
    await Promise.all([
      listWorkspaceDepartments(),
      getCareerPageData(workspace.slug),
      getWorkspaceAiStatus(workspace.id),
      can("jobs:publish"),
      getWorkspaceTimeZoneForJobs(workspace.id),
    ]);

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
    />
  );
}
