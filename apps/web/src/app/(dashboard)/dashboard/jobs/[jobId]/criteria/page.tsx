import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { getCriteria } from "@/features/evaluations/criteria";
import { CriteriaEditor } from "@/features/evaluations/editor/CriteriaEditor";
import { getDashboardJob } from "@/features/jobs/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { recordTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ jobId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobId } = await params;
  return recordTitle("pages.titles.jobCriteria", async () => {
    if (!(await can("jobs:view"))) return null;
    const job = (await getDashboardJob(jobId))?.job;
    if (!job) return null;
    const t = await getTranslations("pages.titles");
    return `${t("jobCriteria")} · ${job.title}`;
  });
}

export default async function JobCriteriaPage({ params }: Props) {
  const { organization } = await requirePagePermission("jobs:view");
  const { jobId } = await params;
  // Also the role's job scope: a job outside it does not exist for this member.
  const result = await getDashboardJob(jobId);
  if (!result) notFound();

  const [t, state, canEdit, canReadApplications, ai] = await Promise.all([
    getTranslations("features.criteriaEditor"),
    getCriteria(jobId),
    can("jobs:edit"),
    can("candidates:view"),
    getWorkspaceAiConfig(organization.id),
  ]);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5">
      <div className="space-y-2">
        <Link
          href={`/dashboard/jobs/${jobId}` as Route}
          className="inline-flex max-w-full items-center gap-1.5 text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <ArrowLeft className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{result.job.title}</span>
        </Link>
        <h1 className="break-words font-display text-page text-near-ink [hyphens:auto]">{t("title")}</h1>
        <p className="text-[13.5px] text-soft-ink">{t("subtitle")}</p>
      </div>
      <CriteriaEditor
        key={jobId}
        jobId={jobId}
        initial={state}
        canEdit={canEdit}
        canReadApplications={canReadApplications}
        aiConfigured={Boolean(ai)}
      />
    </div>
  );
}
