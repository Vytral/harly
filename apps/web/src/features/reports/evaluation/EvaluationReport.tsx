import type { Route } from "next";
import Link from "next/link";
import { ArrowLeft, ChartColumn } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

import { REVIEW_KINDS, SCORE_BANDS, VERDICTS, type EvaluationMonitoring } from "./data";

const VERDICT_KEYS = {
  met: "met",
  partial: "partial",
  not_met: "notMet",
  insufficient_evidence: "insufficient",
  not_applicable: "notApplicable",
} as const;

const HEAD = "px-3 py-2 text-left align-bottom text-xs font-medium text-soft-ink";
const CELL = "px-3 py-2 align-top text-[13px] tabular-nums text-near-ink";
const LINK =
  "rounded font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink";

function ReportTable({ caption, headers, children }: { caption: string; headers: string[]; children: React.ReactNode }) {
  return (
    // Focusable, so a keyboard can scroll a table wider than the screen.
    <div className="overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full min-w-max border-collapse">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-hairline">
            {headers.map((header) => (
              <th key={header} scope="col" className={HEAD}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">{children}</tbody>
      </table>
    </div>
  );
}

export async function EvaluationReport({ report }: { report: EvaluationMonitoring }) {
  const [t, verdicts, recommendations, format] = await Promise.all([
    getTranslations("features.evaluationMonitoring"),
    getTranslations("features.evaluationView.verdicts"),
    getTranslations("features.pool.PoolView.recommendations"),
    getFormatter(),
  ]);
  const min = report.minimumGroupSize;
  const hiddenValue = (
    <span className="text-quiet-mist">
      <span aria-hidden>—</span>
      <span className="sr-only">{t("notShown")}</span>
    </span>
  );
  const count = (value: number | null) => (value === null ? hiddenValue : format.number(value));
  const percent = (value: number | null) =>
    value === null ? hiddenValue : format.number(value / 100, { style: "percent" });
  const versionName = (version: number | null) =>
    version === null ? t("unpublished") : t("versionName", { version });
  const href = (version: string) =>
    `/dashboard/reports/evaluation?job=${report.jobId}&version=${version}` as Route;
  const { selected } = report;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <div className="space-y-2">
        <Link href="/dashboard/reports" className="inline-flex items-center gap-1.5 rounded text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
          <ArrowLeft className="size-3.5" />
          {t("back")}
        </Link>
        <h1 className="font-display text-page text-near-ink [hyphens:auto] break-words">{t("title")}</h1>
        <p className="max-w-3xl text-[13.5px] text-soft-ink">{t("subtitle", { min })}</p>
      </div>

      {report.jobs.length === 0 ? (
        <EmptyState icon={ChartColumn} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-soft-ink">
              {t("job")}
              <select name="job" defaultValue={report.jobId ?? undefined} className="h-9 max-w-full rounded-[var(--radius-btn)] border border-hairline bg-pure-snow px-3 text-[13px] text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                {report.jobs.map((job) => (
                  <option key={job.id} value={job.id}>{job.title}</option>
                ))}
              </select>
            </label>
            <Button type="submit" variant="outline">{t("show")}</Button>
          </form>

          {report.heldBack > 0 ? <p className="text-[13px] text-soft-ink">{t("heldBack", { count: report.heldBack })}</p> : null}

          {report.versions.length === 0 ? (
            <EmptyState icon={ChartColumn} title={t("emptyTitle")} description={t("emptyDescription")} />
          ) : (
            <Card className="gap-3 p-4">
              <h2 className="text-sm font-semibold text-near-ink">{t("byVersion")}</h2>
              <ReportTable
                caption={t("byVersion")}
                headers={[t("version"), t("evaluated"), t("noScore"), t("coverage"), t("insufficient"), t("agreement"), t("overridden"), t("byRules"), t("fellBack")]}
              >
                {report.versions.map((version) => (
                  <tr key={version.rubricId ?? "none"}>
                    <th scope="row" className={`${CELL} text-left font-normal`}>
                      <Link href={href(version.rubricId ?? "none")} aria-current={version.rubricId === selected?.rubricId ? "true" : undefined} className={LINK}>
                        {versionName(version.version)}
                      </Link>
                      {version.publishedAt ? (
                        <span className="block text-xs text-soft-ink">{format.dateTime(new Date(version.publishedAt), { dateStyle: "medium" })}</span>
                      ) : null}
                    </th>
                    <td className={CELL}>{version.evaluated === null ? <span className="text-soft-ink">{t("tooFew", { min })}</span> : count(version.evaluated)}</td>
                    <td className={CELL}>{percent(version.noScoreShare)}</td>
                    <td className={CELL}>{percent(version.averageCoverage)}</td>
                    <td className={CELL}>{percent(version.insufficientShare)}</td>
                    <td className={CELL}>{percent(version.agreementShare)}</td>
                    <td className={CELL}>{percent(version.overrideShare)}</td>
                    <td className={CELL}>{percent(version.rulesShare)}</td>
                    <td className={CELL}>{percent(version.fallbackShare)}</td>
                  </tr>
                ))}
              </ReportTable>
            </Card>
          )}

          {selected?.detail ? (
            <>
              <h2 className="font-display text-xl text-near-ink">{versionName(selected.version)}</h2>
              <Card className="gap-3 p-4">
                <h3 className="text-sm font-semibold text-near-ink">{t("scores")}</h3>
                <ReportTable caption={t("scores")} headers={SCORE_BANDS.map((band) => (band === "none" ? t("noScore") : band))}>
                  <tr>
                    {selected.detail.scores.map((value, index) => (
                      <td key={SCORE_BANDS[index]} className={CELL}>{count(value)}</td>
                    ))}
                  </tr>
                </ReportTable>
              </Card>

              {selected.detail.criteria.length > 0 ? (
                <>
                  <Card className="gap-3 p-4">
                    <h3 className="text-sm font-semibold text-near-ink">{t("verdictsTitle")}</h3>
                    <ReportTable caption={t("verdictsTitle")} headers={[t("criterion"), ...VERDICTS.map((status) => verdicts(VERDICT_KEYS[status])), t("agreement")]}>
                      {selected.detail.criteria.map((criterion) => (
                        <tr key={criterion.key}>
                          <th scope="row" className={`${CELL} max-w-64 whitespace-normal break-words text-left font-normal`}>{criterion.label}</th>
                          {criterion.verdicts.map((value, index) => (
                            <td key={VERDICTS[index]} className={CELL}>{count(value)}</td>
                          ))}
                          <td className={CELL}>{percent(criterion.agreementShare)}</td>
                        </tr>
                      ))}
                    </ReportTable>
                    <p className="text-xs text-soft-ink">{t("agreementHint")}</p>
                  </Card>
                  <Card className="gap-3 p-4">
                    <h3 className="text-sm font-semibold text-near-ink">{t("reviewsTitle")}</h3>
                    <ReportTable caption={t("reviewsTitle")} headers={[t("criterion"), ...REVIEW_KINDS.map((kind) => t(`reviewKinds.${kind}`))]}>
                      {selected.detail.criteria.map((criterion) => (
                        <tr key={criterion.key}>
                          <th scope="row" className={`${CELL} max-w-64 whitespace-normal break-words text-left font-normal`}>{criterion.label}</th>
                          {criterion.reviews.map((value, index) => (
                            <td key={REVIEW_KINDS[index]} className={CELL}>{count(value)}</td>
                          ))}
                        </tr>
                      ))}
                    </ReportTable>
                  </Card>
                </>
              ) : null}

              <Card className="gap-3 p-4">
                <h3 className="text-sm font-semibold text-near-ink">{t("passTitle")}</h3>
                <ReportTable caption={t("passTitle")} headers={[t("recommendation"), t("people"), t("reachedInterview")]}>
                  {selected.detail.recommendations.map((row) => (
                    <tr key={row.value}>
                      <th scope="row" className={`${CELL} text-left font-normal`}>{recommendations(row.value as "yes")}</th>
                      <td className={CELL}>{count(row.people)}</td>
                      <td className={CELL}>{percent(row.advancedShare)}</td>
                    </tr>
                  ))}
                </ReportTable>
              </Card>
            </>
          ) : null}

          <p className="max-w-3xl text-xs text-soft-ink">{t("disclaimer", { min })}</p>
        </>
      )}
    </div>
  );
}
