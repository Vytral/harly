import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { getKitEditor } from "@/features/interview-kits/service";
import { KitEditor } from "@/features/interview-kits/ui/KitEditor";
import { getDashboardJob } from "@/features/jobs/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { recordTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ jobId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobId } = await params;
  return recordTitle("pages.titles.jobInterviewKits", async () => {
    if (!(await can("jobs:view"))) return null;
    const job = (await getDashboardJob(jobId))?.job;
    if (!job) return null;
    const t = await getTranslations("pages.titles");
    return `${t("jobInterviewKits")} · ${job.title}`;
  });
}

export default async function JobInterviewKitsPage({ params }: Props) {
  const { organization } = await requirePagePermission("jobs:view");
  const { jobId } = await params;
  // Also the role's job scope: a job outside it does not exist for this member.
  const result = await getDashboardJob(jobId);
  if (!result) notFound();

  const [t, state, canEdit, ai] = await Promise.all([
    getTranslations("features.interviewKits.editor"),
    getKitEditor(jobId),
    can("jobs:edit"),
    getWorkspaceAiConfig(organization.id),
  ]);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5">
      <div className="space-y-2">
        <Link
          href={`/dashboard/jobs/${jobId}` as Route}
          className="inline-flex max-w-full items-center gap-1.5 rounded text-[13px] font-medium text-soft-ink outline-none hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <ArrowLeft className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{result.job.title}</span>
        </Link>
        <h1 className="break-words font-display text-page text-near-ink [hyphens:auto]">{t("title")}</h1>
        <p className="text-[13.5px] text-soft-ink">{t("subtitle")}</p>
      </div>
      <KitEditor key={jobId} jobId={jobId} state={state} canEdit={canEdit} aiConfigured={Boolean(ai)} />
    </div>
  );
}
