import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { isDemoMode } from "@harly/config";

import { PageTitle } from "@/components/dashboard/PageTitleContext";
import { listPendingWorkflowApprovals } from "@/features/automations/data";
import { PendingApprovalsPanel } from "@/features/automations/PendingApprovalsPanel";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.automations.PendingApprovalsPanel.pageTitle");
}

/** Where an approver decides, with or without access to Automations. */
export default async function ApprovalsPage() {
  if (isDemoMode()) redirect("/dashboard");
  const t = await getTranslations("features.automations.PendingApprovalsPanel");
  const actor = await resolveSearchActor();
  // Only the steps that name this member, on records they can open.
  const approvals = await listPendingWorkflowApprovals({ actor });

  return (
    <div className="w-full max-w-3xl">
      <PageTitle title={t("pageTitle")} />
      {approvals.length === 0 ? (
        <p className="text-sm text-soft-ink">{t("nothingWaiting")}</p>
      ) : (
        <PendingApprovalsPanel initialApprovals={approvals} canManage={actor.permissions.includes("automations:manage")} />
      )}
    </div>
  );
}
