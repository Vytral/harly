import Link from "next/link";
import type { Route } from "next";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Banknote, ClipboardList, FileText, ListChecks, SlidersHorizontal } from "lucide-react";

import { Card, CardHeader } from "@/components/ui/card";
import { enumLabels } from "@/lib/enum-labels";

type JobDetails = {
  id: string;
  department: string | null;
  location: string | null;
  employmentType: string;
  workplaceType: string | null;
  openings: number;
  description: string;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string | null;
  salaryPeriod: string | null;
};

/** Plain text of a description (HTML or Markdown), for a short preview. */
export function descriptionPreview(description: string, max = 420): string {
  const text = description
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_`>[\]]/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * The job's own facts (job page, Details tab), one card per editor section.
 * Each "Edit" opens the editor on that section only; editing never walks the
 * creation wizard.
 */
export function JobDetailsSummary({ job, canEdit }: { job: JobDetails; canEdit: boolean }) {
  const t = useTranslations("jobs.detailsTab");
  const tSection = useTranslations("jobs.form.section");
  const labels = enumLabels(useTranslations("labels.enums"));
  const locale = useLocale();
  const money = (value: number) =>
    job.currency
      ? new Intl.NumberFormat(locale, { style: "currency", currency: job.currency, maximumFractionDigits: 0 }).format(value)
      : new Intl.NumberFormat(locale).format(value);
  const salary =
    job.salaryMin !== null || job.salaryMax !== null
      ? [job.salaryMin, job.salaryMax]
          .filter((value): value is number => value !== null)
          .map(money)
          .join(" – ")
      : null;
  const period =
    job.salaryPeriod === "monthly" ? t("perMonth") : job.salaryPeriod === "annual" ? t("perYear") : null;
  const preview = descriptionPreview(job.description);

  const edit = (section: string) =>
    canEdit ? (
      <Link
        href={`/dashboard/jobs/${job.id}/edit#${section}` as Route}
        className="rounded-sm text-small font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {t("edit")}
      </Link>
    ) : null;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="gap-4">
        <CardHeader icon={ClipboardList} title={tSection("essentials")} action={edit("essentials")} />
        <dl className="space-y-3 px-5">
          <Fact label={t("department")} value={job.department} empty={t("none")} />
          <Fact label={t("location")} value={labels.jobPlace(job)} empty={t("none")} />
          <Fact label={t("employmentType")} value={labels.employmentType(job.employmentType)} empty={t("none")} />
          <Fact label={t("openings")} value={job.openings} empty={t("none")} />
        </dl>
      </Card>
      <Card className="gap-4">
        <CardHeader icon={Banknote} title={tSection("compensation")} action={edit("compensation")} />
        <dl className="space-y-3 px-5">
          <Fact label={t("salary")} value={salary ? [salary, period].filter(Boolean).join(" ") : null} empty={t("notShared")} />
        </dl>
      </Card>
      <Card className="gap-4 lg:col-span-2">
        <CardHeader icon={FileText} title={tSection("description")} action={edit("description")} />
        <p className="px-5 text-body text-soft-ink">{preview || t("noDescription")}</p>
      </Card>
      <Card className="gap-4">
        <CardHeader icon={ListChecks} title={tSection("application")} action={edit("application")} />
        <p className="px-5 text-body text-soft-ink">{t("applicationHint")}</p>
      </Card>
      <Card className="gap-4">
        <CardHeader icon={SlidersHorizontal} title={tSection("advanced")} action={edit("advanced")} />
        <p className="px-5 text-body text-soft-ink">{t("advancedHint")}</p>
      </Card>
    </div>
  );
}

function Fact({ label, value, empty }: { label: string; value: ReactNode; empty: string }) {
  const missing = value === null || value === undefined || value === "";
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-small text-soft-ink">{label}</dt>
      <dd className={missing ? "text-body text-faint-ink" : "text-right text-body text-near-ink"}>
        {missing ? empty : value}
      </dd>
    </div>
  );
}
