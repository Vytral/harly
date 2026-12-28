import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { loadComparison } from "@/features/evaluations/compare/data";
import { CompareView } from "@/features/evaluations/compare/CompareView";
import { getDashboardJob } from "@/features/jobs/data";
import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ jobId: string }>;
  searchParams: Promise<{ applications?: string | string[] }>;
};

export async function generateMetadata(): Promise<Metadata> {
  // No names: review without names must hold for tab titles and history too.
  const t = await getTranslations("pages.titles");
  return { title: t("jobCompare") };
}

export default async function CompareCandidatesPage({ params, searchParams }: Props) {
  const { organization } = await requirePagePermission("candidates:view");
  const { jobId } = await params;
  // Also the role's job scope: a job outside it does not exist for this member.
  const result = await getDashboardJob(jobId);
  if (!result) notFound();
  const ids = [(await searchParams).applications ?? []].flat().flatMap((value) => value.split(","));

  const [t, comparison, reasons, canDecide, canReject] = await Promise.all([
    getTranslations("features.evaluationCompare"),
    loadComparison(jobId, ids),
    listRejectionReasons(organization.id),
    can("candidates:move"),
    can("candidates:reject"),
  ]);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <div className="space-y-2">
        <Link
          href={`/dashboard/jobs/${jobId}` as Route}
          className="inline-flex max-w-full items-center gap-1.5 rounded text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <ArrowLeft className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{result.job.title}</span>
        </Link>
        <h1 className="break-words font-display text-page text-near-ink [hyphens:auto]">{t("title")}</h1>
        <p className="text-[13.5px] text-soft-ink">{t("subtitle")}</p>
      </div>
      <CompareView
        comparison={comparison}
        reasons={reasons.map(({ code, label }) => ({ code, label }))}
        canDecide={canDecide}
        canReject={canReject}
      />
    </div>
  );
}
