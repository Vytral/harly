import { notFound } from "next/navigation";

import { CareerPageBuilder } from "@/features/career-page/builder/CareerPageBuilder";
import { getCareerPageData } from "@/features/career-page/data";
import { getJobAlertForm } from "@/features/job-alerts/form-data";
import { getCareerPageEditorState } from "@/features/career-page/draft";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getLegalSettingsData } from "@/features/workspaces/legal-settings-actions";
import { VALID_LEGAL_SLUGS } from "@/features/legal/data";
import { getPublicBoardBase } from "@/lib/public-urls";
import { presetCopies } from "@/features/career-page/preset-copy";
import { careerPreviewMessages } from "@/features/career-page/preview-messages";
import { locales, type Locale } from "@/i18n/config";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.careerPage");
}

export default async function CareerPagePage() {
  const { organization } = await requirePagePermission("settings:edit");
  const [data, editor, legalSettings, boardBase] = await Promise.all([
    getCareerPageData(organization.slug),
    getCareerPageEditorState(),
    getLegalSettingsData(),
    getPublicBoardBase(organization.slug),
  ]);

  if (!data) {
    notFound();
  }

  const jobAlerts = await getJobAlertForm(data.workspace, data.jobs, { inert: true });

  const availableLegalPages = VALID_LEGAL_SLUGS.filter(
    (slug) => {
      const key = slug
        .replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        .replace(/^[a-z]/, (c) => c.toUpperCase())
        .replace(/^./, (c) => c.toLowerCase()) as keyof typeof legalSettings.legalPages;
      return Boolean(legalSettings.legalPages[key]);
    },
  );

  return (
    <CareerPageBuilder
      initialConfig={editor.config}
      initialDraft={editor.hasDraft}
      initialVersion={editor.version}
      published={data.config.template !== ""}
      jobAlerts={jobAlerts}
      workspace={data.workspace}
      boardBase={boardBase}
      presetCopies={presetCopies()}
      previewMessages={
        Object.fromEntries(locales.map((locale) => [locale, careerPreviewMessages(locale)])) as Record<
          Locale,
          ReturnType<typeof careerPreviewMessages>
        >
      }
      jobs={data.jobs.map((job) => ({
        id: job.id,
        slug: job.slug,
        title: job.title,
        department: job.department,
        location: job.location,
        employmentType: job.employmentType,
        workplaceType: job.workplaceType,
        salaryMin: job.salaryMin,
        salaryMax: job.salaryMax,
        currency: job.currency,
        salaryPeriod: job.salaryPeriod,
      }))}
      availableLegalPages={availableLegalPages}
    />
  );
}
