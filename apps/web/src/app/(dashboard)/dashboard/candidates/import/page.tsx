import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRight } from "lucide-react";

import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/PageHeader";
import { listImportRunsAction } from "@/features/imports/actions";
import { RunHistory } from "@/features/imports/ui/RunHistory";
import { SourceSetup } from "@/features/imports/ui/SourceSetup";
import { sourceMeta, SOURCES, type SourceMeta } from "@/features/imports/ui/sources";
import { listJobOptions } from "@/features/jobs/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.importRuns.title");
}

const HOME = "/dashboard/candidates/import" as Route;

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ source?: string | string[] }> }) {
  await requirePagePermission("candidates:edit");
  const t = await getTranslations("features.importRuns");
  const selected = sourceMeta([(await searchParams).source].flat()[0]);
  const name = (source: SourceMeta) => source.name ?? t("sources.csv.name");

  if (selected) {
    const jobs = selected.unavailable
      ? []
      : (await listJobOptions()).filter((job) => job.status === "open").map(({ id, title }) => ({ id, title }));
    return (
      <div className="space-y-6">
        <PageHeader back={{ href: HOME, label: t("title") }} title={t("setup.title", { source: name(selected) })} />
        {selected.unavailable ? (
          <Callout tone="warning" title={t("greenhouse.title")}>
            <p>{t("greenhouse.body")}</p>
            <Link className="mt-2 inline-flex min-h-6 items-center font-medium text-near-ink underline" href={`${HOME}?source=csv` as Route}>
              {t("greenhouse.useCsv")}
            </Link>
          </Callout>
        ) : (
          <>
            <Card>
              <CardContent className="grid gap-5 md:grid-cols-2">
                {(["brings", "leavesOut"] as const).map((side) => (
                  <section key={side} className="space-y-2">
                    <h2 className="text-[15px] font-semibold text-near-ink">{t(`coverage.${side}Title`)}</h2>
                    <ul className="list-disc space-y-1 pl-5 text-small text-soft-ink">
                      {selected[side].map((item) => (
                        <li key={item}>{t(`coverage.${side}.${item}` as never)}</li>
                      ))}
                    </ul>
                  </section>
                ))}
                <p className="text-small text-soft-ink md:col-span-2">{t("coverage.erased")}</p>
              </CardContent>
            </Card>
            <SourceSetup key={selected.key} source={selected.key} jobs={jobs} />
          </>
        )}
      </div>
    );
  }

  const history = await listImportRunsAction();
  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/dashboard/candidates" as Route, label: t("backToCandidates") }}
        title={t("title")}
        description={t("intro")}
      />
      <section aria-labelledby="import-sources" className="space-y-3">
        <h2 id="import-sources" className="text-[15px] font-semibold text-near-ink">
          {t("chooseSource")}
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {SOURCES.map((source) => (
            <li key={source.key}>
              <Link
                href={`${HOME}?source=${source.key}` as Route}
                className="flex h-full items-start gap-3 rounded-[var(--radius-card)] bg-card p-4 shadow-[var(--shadow-card)] outline-none transition-colors hover:bg-row-wash focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md bg-card-inset">
                  <source.logo className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-near-ink">{name(source)}</span>
                  <span className="block text-small text-soft-ink hyphens-auto">{t(`sources.${source.key}.hint`)}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-soft-ink" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {history.success ? (
        <RunHistory initial={history.runs} initialHasMore={history.hasMore} />
      ) : (
        <Callout tone="danger">{history.error}</Callout>
      )}
    </div>
  );
}
