import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/PageHeader";
import { getImportRunAction, previewImportRunAction } from "@/features/imports/actions";
import { RunScreen } from "@/features/imports/ui/RunScreen";
import { sourceMeta } from "@/features/imports/ui/sources";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.importRuns.title");
}

export default async function ImportRunPage({ params }: { params: Promise<{ runId: string }> }) {
  await requirePagePermission("candidates:edit");
  const { runId } = await params;
  const t = await getTranslations("features.importRuns");
  // The data functions decide who may see a run; to anyone else it does not exist.
  const result = await getImportRunAction(runId);
  if (!result.success) {
    if (result.code === "not_found") notFound();
    throw new Error(result.error);
  }
  const { run } = result;
  const preview = run.status === "ready" || run.status === "draft" ? await previewImportRunAction(runId) : null;
  const source = sourceMeta(run.source)?.name ?? t("sources.csv.name");

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/dashboard/candidates/import" as Route, label: t("title") }}
        title={t("history.runName", { source, job: run.jobTitle ?? t("history.unknownJob") })}
        meta={run.createdByName ? t("run.startedBy", { name: run.createdByName }) : undefined}
      />
      <RunScreen key={run.id} initial={run} initialPreview={preview?.success ? preview.preview : null} />
    </div>
  );
}
