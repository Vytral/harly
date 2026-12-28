import { ChartColumn } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { isUnrestrictedScope } from "@/features/search/scope";
import { getReportsData } from "@/features/reports/data";
import { getDiversityReport } from "@/features/reports/advanced";
import { getWorkspaceTimeZone } from "@/features/reports/canonical";
import { resolveWindow } from "@/features/reports/window";
import { normalizeReportRange } from "@/features/reports/ranges";
import { ReportsDashboard } from "@/features/reports/ReportsDashboard";
import { SurveyReportCard } from "@/features/survey/SurveyReportCard";
import {
  getRolePermissions,
  getRolePolicy,
  requirePagePermission,
} from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type ReportsPageProps = {
  searchParams: Promise<{ range?: string }>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.reports");
}

export default async function ReportsPage({ searchParams }: ReportsPageProps) {
  const context = await requirePagePermission("reports:read");
  // Reports are workspace-wide and cannot be filtered by job, so a role limited
  // to specific jobs gets an explanation instead of the metrics.
  const policy = await getRolePolicy(context.organization.id, context.roleKey);
  if (!isUnrestrictedScope(policy.scope)) {
    const t = await getTranslations("pages.dashboardReports.page");
    const tEvaluation = await getTranslations("features.evaluationMonitoring");
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={ChartColumn}
          title={t("restrictedTitle")}
          description={t("restrictedDescription")}
          // This one report can be limited to the role's jobs.
          action={
            <Button asChild variant="outline">
              <Link href="/dashboard/reports/evaluation">{tEvaluation("open")}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const { range: rangeRaw } = await searchParams;
  const parsed = Number(rangeRaw);
  const rangeDays = normalizeReportRange(parsed);

  const workspaceId = context.organization.id;
  const [data, permissions, diversity] = await Promise.all([
    getReportsData(rangeDays),
    getRolePermissions(workspaceId, context.roleKey),
    getWorkspaceTimeZone(workspaceId).then((timeZone) =>
      getDiversityReport({
        workspaceId,
        window: resolveWindow(rangeDays, timeZone, new Date()),
        actor: { scope: policy.scope },
      }),
    ),
  ]);

  return (
    <div className="space-y-5">
      <ReportsDashboard data={data} diversity={diversity} canViewCandidates={permissions.includes("candidates:view")} canViewJobs={permissions.includes("jobs:view")} />
      <SurveyReportCard workspaceId={workspaceId} />
    </div>
  );
}
