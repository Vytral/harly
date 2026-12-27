import { notFound, redirect } from "next/navigation";
import { isDemoMode } from "@harly/config";

import { getBuilderData } from "@/features/automations/builder-data";
import { WorkflowBuilder } from "@/features/automations/builder/WorkflowBuilder";
import { getWorkflow, serializeWorkflow } from "@/features/automations/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { isWorkspaceAiEnabled } from "@/lib/ai/availability";
import type { Metadata } from "next";
import { pageTitle, recordTitle } from "@/lib/page-title";
import { can } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (id === "new") return pageTitle("pages.titles.newAutomation");
  return recordTitle("pages.titles.automation", async () => {
    if (!(await can("automations:manage"))) return null;
    const { organization } = await getWorkspaceContext();
    return (await getWorkflow({ workspaceId: organization.id, id })).name;
  });
}

export default async function WorkflowBuilderRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (isDemoMode()) {
    redirect("/dashboard/automations");
  }

  const [{ id }, workspace] = await Promise.all([
    params,
    requirePagePermission("automations:manage"),
  ]);

  const isNew = id === "new";
  const [initial, builderData, aiConfigured] = await Promise.all([
    isNew
      ? Promise.resolve(null)
      : getWorkflow({ workspaceId: workspace.organization.id, id })
          .then(serializeWorkflow)
          .catch(() => null),
    getBuilderData(isNew ? undefined : id),
    isWorkspaceAiEnabled(workspace.organization.id),
  ]);

  if (!isNew && !initial) notFound();

  return <WorkflowBuilder initial={initial} builderData={builderData} isNew={isNew} aiConfigured={aiConfigured} />;
}
