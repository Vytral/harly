import { getLocale, getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";

import { surveySummary } from "./report";
import { surveyEnabled } from "./service";

export async function SurveyReportCard({ workspaceId }: { workspaceId: string }) {
  const [enabled, summary] = await Promise.all([surveyEnabled(workspaceId), surveySummary(workspaceId)]);
  if (!enabled && !summary.total) return null;
  const t = await getTranslations("features.survey.report");
  const locale = await getLocale();
  const month = (value: string) =>
    new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`));
  const line = (label: string, figures: { responses: number; averageRating: number }, key: string) => (
    <li key={key} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
      <span className="min-w-0 break-words">{label}</span>
      <span className="text-soft-ink">{t("figures", { rating: figures.averageRating, count: figures.responses })}</span>
    </li>
  );
  return (
    <Card className="space-y-4 p-5">
      <div className="space-y-1">
        <h2 className="text-heading font-semibold text-near-ink">{t("title")}</h2>
        <p className="text-sm text-soft-ink">{t("description", { minimum: summary.minimumResponses })}</p>
      </div>
      {summary.total ? (
        <>
          <p className="text-sm">
            {t("figures", { rating: summary.total.averageRating, count: summary.total.responses })}{" "}
            <span className="text-soft-ink">{t("clarity", summary.total.clarity)}</span>
          </p>
          <ul aria-label={t("byMonth")} className="divide-y divide-hairline">
            {summary.byMonth.map((row) => line(month(row.month), row, row.month))}
          </ul>
          {summary.byJob.length > 0 ? (
            <ul aria-label={t("byJob")} className="divide-y divide-hairline">
              {summary.byJob.map((row) => line(row.title, row, row.jobId))}
            </ul>
          ) : null}
          {summary.comments.length > 0 ? (
            <details className="space-y-2">
              <summary className="cursor-pointer text-sm font-semibold">{t("comments", { count: summary.comments.length })}</summary>
              <p className="text-xs text-soft-ink">{t("commentsNote")}</p>
              <ul className="space-y-2">
                {summary.comments.map((comment, index) => (
                  <li key={index} className="whitespace-pre-wrap break-words rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm">
                    {comment}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-soft-ink">{t("empty", { minimum: summary.minimumResponses })}</p>
      )}
    </Card>
  );
}
