"use client";

import { useEffect, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { DataTable, DataTableCard } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";

import { listImportRunsAction } from "../actions";
import { WORKING_STATUSES, type ImportRunView } from "../types";
import { RunStatus, useSourceName } from "./common";

const POLL_MS = 3_000;

export const runHref = (id: string) => `/dashboard/candidates/import/${id}` as Route;

export function RunHistory({ initial, initialHasMore }: { initial: ImportRunView[]; initialHasMore: boolean }) {
  const t = useTranslations("features.importRuns");
  const format = useFormatter();
  const sourceName = useSourceName();
  const [runs, setRuns] = useState(initial);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = runs.some((run) => WORKING_STATUSES.includes(run.status));

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(async () => {
      const result = await listImportRunsAction().catch(() => null);
      if (!result?.success) return;
      const fresh = new Map(result.runs.map((run) => [run.id, run]));
      setRuns((current) => current.map((run) => fresh.get(run.id) ?? run));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working]);

  async function older() {
    setLoading(true);
    setError(null);
    const result = await listImportRunsAction(runs.length).catch(() => null);
    setLoading(false);
    if (!result?.success) return setError(result?.error ?? t("requestFailed"));
    setRuns((current) => [...current, ...result.runs.filter((run) => !current.some((item) => item.id === run.id))]);
    setHasMore(result.hasMore);
  }

  const date = (value: string) => format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  const link = (run: ImportRunView) => (
    <Link
      href={runHref(run.id)}
      className="inline-flex min-h-6 items-center rounded font-medium text-near-ink underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {t("history.runName", { source: sourceName(run.source), job: run.jobTitle ?? t("history.unknownJob") })}
    </Link>
  );
  const result = (run: ImportRunView) =>
    t("history.result", { added: run.counts.created + run.counts.linked, removed: run.counts.removed });

  return (
    <section aria-labelledby="import-history" className="space-y-3">
      <h2 id="import-history" className="text-[15px] font-semibold text-near-ink">
        {t("history.title")}
      </h2>
      <DataTableCard>
        <DataTable<ImportRunView>
          label={t("history.title")}
          rows={runs}
          rowId={(run) => run.id}
          rowLabel={(run) => sourceName(run.source)}
          keyboard={false}
          columns={[
            { id: "run", header: t("history.import"), cell: link },
            { id: "status", header: t("history.status"), cell: (run) => <RunStatus status={run.status} /> },
            { id: "result", header: t("history.added"), cell: result },
            { id: "by", header: t("history.by"), priority: "lg", cell: (run) => run.createdByName ?? "" },
            { id: "date", header: t("history.date"), priority: "md", cell: (run) => date(run.createdAt) },
          ]}
          renderMobileRow={(run) => (
            <div className="space-y-1 px-4 py-3">
              <div>{link(run)}</div>
              <div className="flex flex-wrap items-center gap-2 text-small text-soft-ink">
                <RunStatus status={run.status} />
                <span>{result(run)}</span>
              </div>
              <p className="text-small text-soft-ink">
                {[run.createdByName, date(run.createdAt)].filter(Boolean).join(" · ")}
              </p>
            </div>
          )}
          empty={<EmptyState compact title={t("history.emptyTitle")} description={t("history.emptyBody")} />}
        />
      </DataTableCard>
      {error ? <p role="alert" className="text-small text-destructive">{error}</p> : null}
      {hasMore ? (
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void older()}>
          {t("history.older")}
        </Button>
      ) : null}
    </section>
  );
}
