"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";

import { cancelImportRunAction, listImportPreviewRowsAction, startImportRunAction } from "../actions";
import { RESUME_SOURCES, type ImportPreview, type ImportPreviewFilter, type ImportPreviewRow, type ImportRunView } from "../types";
import { Count, Tiles, useSourceName } from "./common";
import { usePaged } from "./use-paged";

const FILTERS = ["all", "add", "existing", "leftOut"] as const satisfies readonly ImportPreviewFilter[];

export function PreviewSection({
  run,
  preview,
  busy,
  perform,
}: {
  run: ImportRunView;
  preview: ImportPreview | null;
  busy: boolean;
  perform: (request: () => Promise<{ success: boolean; error?: string }>) => Promise<void>;
}) {
  const t = useTranslations("features.importRuns");
  const confirm = useConfirm();
  const sourceName = useSourceName();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [automations, setAutomations] = useState(run.options.triggerAutomations);
  const [resumes, setResumes] = useState(run.options.includeResumes);
  const list = usePaged<ImportPreviewRow>(
    `${run.id}:${filter}:${run.counts.found}`,
    (cursor) => listImportPreviewRowsAction(run.id, { filter, cursor }),
    t("requestFailed"),
  );
  const canResume = RESUME_SOURCES.includes(run.source) && run.options.includeResumes;
  const withResumes = resumes && run.hasCredentials;
  const toAdd = preview ? preview.newPeople + preview.existingPeople - preview.alreadyInJob : 0;

  async function start() {
    if (automations) {
      const ok = await confirm({
        tone: "warning",
        title: t("preview.automationsTitle", { count: toAdd }),
        description: t("preview.automationsBody"),
        confirmLabel: t("preview.start", { count: toAdd }),
      });
      if (!ok) return;
    }
    await perform(() => startImportRunAction(run.id, { triggerAutomations: automations, includeResumes: withResumes }));
  }

  async function discard() {
    const ok = await confirm({
      tone: "warning",
      title: t("preview.discardTitle"),
      description: t("preview.discardBody"),
      confirmLabel: t("preview.discard"),
    });
    if (ok) await perform(() => cancelImportRunAction(run.id));
  }

  const kind = (row: ImportPreviewRow) => (
    <span className="block">
      <span className={row.kind === "new" || row.kind === "existing" ? "text-near-ink" : "text-warning-clay"}>
        {t(`preview.kind.${row.kind}`)}
      </span>
      {row.reasonMessage ? <span className="block text-soft-ink">{row.reasonMessage}</span> : null}
      {row.nameDiffers ? <span className="block text-soft-ink">{t("preview.nameDiffers")}</span> : null}
    </span>
  );
  const name = (row: ImportPreviewRow) => row.name ?? t("file.noName");

  return (
    <div className="space-y-6">
      {run.status === "draft" ? (
        <Callout tone="info">{t("preview.draft", { count: run.counts.found })}</Callout>
      ) : null}

      <section aria-labelledby="preview-title" className="space-y-3">
        <h2 id="preview-title" className="text-[15px] font-semibold text-near-ink">
          {t("preview.title")}
        </h2>
        <p className="text-small text-soft-ink">{t("preview.nothingWritten", { source: sourceName(run.source) })}</p>
        {preview ? (
          <Tiles
            items={[
              { label: t("preview.tiles.new"), value: preview.newPeople },
              { label: t("preview.tiles.existing"), value: preview.existingPeople - preview.alreadyInJob },
              { label: t("preview.tiles.leftOut"), value: preview.total - toAdd },
              { label: t("preview.tiles.invalid"), value: preview.invalid + preview.unreadable },
            ]}
          />
        ) : null}
        <p className="text-small text-soft-ink">{t("preview.rules")}</p>
        <Callout tone="info">{t("preview.erasedPeople")}</Callout>
      </section>

      <Card>
        <CardContent className="space-y-4">
          {canResume ? (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={withResumes}
                disabled={busy || !run.hasCredentials}
                onCheckedChange={(value) => setResumes(value === true)}
              />
              <span>
                <span className="block">{t("setup.resumes")}</span>
                <span className="block text-small text-soft-ink">
                  {run.hasCredentials ? t("setup.resumesHelp") : t("preview.resumesGone")}
                </span>
              </span>
            </label>
          ) : null}
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={automations}
              disabled={busy}
              onCheckedChange={(value) => setAutomations(value === true)}
            />
            <span>
              <span className="block">{t("preview.automations")}</span>
              <span className="block text-small text-soft-ink">{t("preview.automationsHelp")}</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !preview || toAdd === 0 || !run.can.start} onClick={() => void start()}>
              {t("preview.start", { count: toAdd })}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void discard()}>
              {t("preview.discard")}
            </Button>
          </div>
          <p className="text-small text-soft-ink">{t("preview.expires")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3">
          <div role="group" aria-label={t("preview.filterLabel")} className="flex flex-wrap gap-2">
            {FILTERS.map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={filter === value ? "secondary" : "ghost"}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {t(`preview.filters.${value}`)}
              </Button>
            ))}
          </div>
          {list.error ? <Callout tone="danger">{list.error}</Callout> : null}
          <DataTable<ImportPreviewRow>
            label={t("preview.title")}
            rows={list.rows}
            rowId={(row) => String(row.row)}
            rowLabel={name}
            keyboard={false}
            loading={list.loading && list.rows.length === 0}
            loadMore={{ hasMore: list.hasMore, loading: list.loading, onLoadMore: list.more }}
            columns={[
              { id: "row", header: t("preview.row"), priority: "md", cell: (row) => <Count value={row.row} /> },
              { id: "name", header: t("preview.name"), cell: name },
              { id: "email", header: t("preview.email"), cell: (row) => row.email ?? "" },
              { id: "kind", header: t("preview.outcome"), cell: kind },
            ]}
            renderMobileRow={(row) => (
              <div className="space-y-0.5 py-3 text-small break-words">
                <p className="font-medium text-near-ink">{name(row)}</p>
                <p className="text-soft-ink">{row.email}</p>
                {kind(row)}
              </div>
            )}
            empty={<EmptyState compact title={t("preview.emptyTitle")} description={t("preview.emptyBody")} />}
          />
        </CardContent>
      </Card>
    </div>
  );
}
