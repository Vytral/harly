"use client";

import { useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";

import { listImportItemsAction } from "../actions";
import type { ImportItemFilter, ImportItemView, ImportRunView } from "../types";
import { Count } from "./common";
import { usePaged } from "./use-paged";

export function ItemList({ run, filters }: { run: ImportRunView; filters: readonly ImportItemFilter[] }) {
  const t = useTranslations("features.importRuns");
  const [filter, setFilter] = useState<ImportItemFilter>(filters[0]!);
  const list = usePaged<ImportItemView>(
    // Counts move when a retry or an undo changes the records.
    `${run.id}:${filter}:${run.status}:${run.counts.created}:${run.counts.failed}:${run.counts.removed}:${run.counts.kept}`,
    async (cursor) => {
      const page = await listImportItemsAction(run.id, { filter, cursor });
      return page.success ? { success: true, rows: page.items, nextCursor: page.nextCursor } : page;
    },
    t("requestFailed"),
  );

  const who = (item: ImportItemView) => {
    const label = item.email ?? t("results.noEmail");
    return item.candidateId && item.outcome !== "removed" ? (
      <Link
        href={`/dashboard/candidates/${item.candidateId}` as Route}
        className="inline-flex min-h-6 items-center rounded break-all text-near-ink underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {label}
      </Link>
    ) : (
      <span className="break-all">{label}</span>
    );
  };
  const what = (item: ImportItemView) => (
    <span className="block">
      <span className="text-near-ink">{t(`results.outcome.${item.outcome}`)}</span>
      {item.reasonMessage ? <span className="block text-soft-ink">{item.reasonMessage}</span> : null}
      {item.undo?.action === "keep" && item.undo.reasonMessage ? (
        <span className="block text-soft-ink">{t("undo.keptReason", { reason: item.undo.reasonMessage })}</span>
      ) : null}
    </span>
  );

  return (
    <div className="space-y-3">
      {filters.length > 1 ? (
        <div role="group" aria-label={t("results.filterLabel")} className="flex flex-wrap gap-2">
          {filters.map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={filter === value ? "secondary" : "ghost"}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {t(`results.filters.${value}`)}
            </Button>
          ))}
        </div>
      ) : null}
      {list.error ? <Callout tone="danger">{list.error}</Callout> : null}
      <DataTable<ImportItemView>
        label={t(`results.filters.${filter}`)}
        rows={list.rows}
        rowId={(item) => item.id}
        rowLabel={(item) => item.email ?? String(item.row ?? "")}
        keyboard={false}
        loading={list.loading && list.rows.length === 0}
        loadMore={{ hasMore: list.hasMore, loading: list.loading, onLoadMore: list.more }}
        columns={[
          { id: "row", header: t("preview.row"), priority: "md", cell: (item) => (item.row === null ? "" : <Count value={item.row} />) },
          { id: "who", header: t("preview.email"), cell: who },
          { id: "what", header: t("preview.outcome"), cell: what },
        ]}
        renderMobileRow={(item) => (
          <div className="space-y-0.5 py-3 text-small break-words">
            <p>{who(item)}</p>
            {what(item)}
          </div>
        )}
        empty={<EmptyState compact title={t("results.emptyTitle")} description={t("results.emptyBody")} />}
      />
    </div>
  );
}

export function ResultFile({ run }: { run: ImportRunView }) {
  const t = useTranslations("features.importRuns");
  return (
    <Button asChild variant="outline" size="sm">
      <a href={`/dashboard/candidates/import/${run.id}/results.csv`} download>
        <Download aria-hidden className="size-3.5" />
        {t("results.download")}
      </a>
    </Button>
  );
}

export function ResultList({ run }: { run: ImportRunView }) {
  const t = useTranslations("features.importRuns");
  return (
    <Card>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-near-ink">{t("results.records")}</h2>
          <ResultFile run={run} />
        </div>
        <ItemList run={run} filters={["problems", "created", "linked", "all"]} />
        <p className="text-small text-soft-ink">{t("results.retention")}</p>
      </CardContent>
    </Card>
  );
}
