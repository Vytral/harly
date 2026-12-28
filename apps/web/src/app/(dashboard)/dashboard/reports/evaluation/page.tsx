import type { Metadata } from "next";

import { EvaluationReport } from "@/features/reports/evaluation/EvaluationReport";
import { loadEvaluationMonitoring } from "@/features/reports/evaluation/data";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ job?: string; version?: string }> };

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.evaluationReport");
}

export default async function EvaluationReportPage({ searchParams }: Props) {
  await requirePagePermission("reports:read");
  const [actor, { job, version }] = await Promise.all([resolveSearchActor(), searchParams]);
  // A role limited to some jobs sees the report of those jobs only.
  const report = await loadEvaluationMonitoring(actor, { jobId: job, rubricId: version });
  return <EvaluationReport report={report} />;
}
