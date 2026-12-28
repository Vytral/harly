import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CareerPageRender } from "@/features/career-page/CareerPageRender";
import { CareerPreviewLocale } from "@/features/career-page/CareerPreviewLocale";
import { getCareerPreviewData } from "@/features/career-page/preview";
import { careerPreviewMessages } from "@/features/career-page/preview-messages";
import { getJobAlertForm } from "@/features/job-alerts/form-data";
import { getPublicBoardBase } from "@/lib/public-urls";

export const dynamic = "force-dynamic";

/** The token is the credential: never indexed, never passed on as a referrer. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function CareerPreviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const data = await getCareerPreviewData((await params).token);
  if (!data) notFound();
  const { workspace, jobs, config } = data;

  return (
    <CareerPreviewLocale locale={config.language} messages={careerPreviewMessages(config.language)}>
      <CareerPageRender
        config={config}
        workspace={workspace}
        jobs={jobs.map(({ id, slug, title, department, location, employmentType, workplaceType, salaryMin, salaryMax, currency, salaryPeriod }) => ({ id, slug, title, department, location, employmentType, workplaceType, salaryMin, salaryMax, currency, salaryPeriod }))}
        boardRoot={await getPublicBoardBase(workspace.slug)}
        jobAlerts={await getJobAlertForm(workspace, jobs, { inert: true })}
      />
    </CareerPreviewLocale>
  );
}
