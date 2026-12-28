"use client";

import Link from "next/link";
import { HeartHandshake } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Tile } from "@/components/dashboard/widgets/primitives";
import { IconTile } from "@/components/ui/icon-tile";
import { officialSelfIdLabel } from "@/features/compliance/self-id-form";

import type { DiversityCoverage, DiversityDimension, DiversityRow } from "./advanced";

const DIMENSIONS: DiversityDimension[] = ["gender", "ethnicity", "disability", "veteranStatus"];

export type DiversityReport = {
  rows: DiversityRow[];
  coverage: DiversityCoverage;
  minimumGroupSize: number;
};

/**
 * Voluntary self-identification, in aggregate only. Groups with fewer people
 * than the minimum show no numbers at all, and a small number of hires is
 * withheld, so nobody can be singled out.
 */
export function DiversityPanel({ report, rangeLabel }: { report: DiversityReport; rangeLabel: string }) {
  const t = useTranslations("features.reports.diversity");
  const locale = useLocale();
  const format = (value: number) => value.toLocaleString(locale);

  function valueLabel(value: string) {
    const key = `values.${value}`;
    if (t.has(key)) return t(key);
    return officialSelfIdLabel(value) ?? value;
  }

  const byDimension = DIMENSIONS.map((dimension) => ({
    dimension,
    rows: report.rows
      .filter((row) => row.dimension === dimension)
      .sort((a, b) => {
        if (a.value === "declined") return 1;
        if (b.value === "declined") return -1;
        if (a.suppressed !== b.suppressed) return a.suppressed ? 1 : -1;
        return (b.suppressed ? 0 : b.people) - (a.suppressed ? 0 : a.people);
      }),
  })).filter((group) => group.rows.length > 0);

  return (
    <Tile className="gap-5 p-5">
      <div className="flex items-start gap-2.5">
        <IconTile icon={HeartHandshake} />
        <div className="min-w-0">
          <h2 className="text-title font-semibold text-near-ink">{t("title")}</h2>
          <p className="text-caption text-soft-ink">
            {t("subtitle", { range: rangeLabel, size: report.minimumGroupSize })}
          </p>
        </div>
      </div>

      {report.coverage.responded === 0 ? (
        <div className="rounded-[var(--radius-inner)] bg-card-inset px-4 py-5 text-sm text-soft-ink">
          <p>{t("empty", { range: rangeLabel })}</p>
          <Link href="/settings/legal#self-identification" className="mt-1 inline-block font-medium text-near-ink underline underline-offset-2">
            {t("emptyAction")}
          </Link>
        </div>
      ) : (
        <>
          <p className="text-sm text-soft-ink">
            {t("coverage", {
              responded: format(report.coverage.responded),
              people: format(report.coverage.people),
            })}
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            {byDimension.map(({ dimension, rows }) => {
              const shown = rows.filter((row) => !row.suppressed);
              const total = shown.reduce((sum, row) => sum + (row.suppressed ? 0 : row.people), 0);
              return (
                <section
                  key={dimension}
                  aria-labelledby={`diversity-${dimension}`}
                  className="rounded-[var(--radius-inner)] border border-hairline p-4"
                >
                  <h3 id={`diversity-${dimension}`} className="text-sm font-semibold text-near-ink">
                    {t(`dimensions.${dimension}`)}
                  </h3>
                  <table className="mt-3 w-full text-sm">
                    <caption className="sr-only">{t(`dimensions.${dimension}`)}</caption>
                    <thead>
                      <tr className="text-left text-caption text-soft-ink">
                        <th scope="col" className="pb-2 font-medium">{t("group")}</th>
                        <th scope="col" className="pb-2 text-right font-medium">{t("people")}</th>
                        <th scope="col" className="pb-2 text-right font-medium">{t("hires")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {rows.map((row) => (
                        <tr key={row.value}>
                          <th scope="row" className="py-2 pr-3 text-left font-normal text-near-ink">
                            <span className="block">{valueLabel(row.value)}</span>
                            {!row.suppressed && total > 0 ? (
                              <span aria-hidden className="mt-1 block h-1.5 overflow-hidden rounded-full bg-card-inset">
                                <span
                                  className="block h-full rounded-full bg-near-ink/70"
                                  style={{ width: `${Math.round((row.people / total) * 100)}%` }}
                                />
                              </span>
                            ) : null}
                          </th>
                          {row.suppressed ? (
                            <td colSpan={2} className="py-2 text-right text-caption text-soft-ink">
                              {t("suppressed", { size: report.minimumGroupSize })}
                            </td>
                          ) : (
                            <>
                              <td className="py-2 text-right tabular-nums text-near-ink">{format(row.people)}</td>
                              <td className="py-2 text-right tabular-nums text-near-ink">
                                {row.hires === null ? (
                                  <span className="text-caption text-soft-ink">{t("hiresWithheld")}</span>
                                ) : (
                                  format(row.hires)
                                )}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              );
            })}
          </div>
          <p className="text-caption text-soft-ink">{t("privacyNote")}</p>
        </>
      )}
    </Tile>
  );
}
