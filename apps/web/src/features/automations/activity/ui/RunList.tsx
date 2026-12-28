"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import type { BulkResult } from "@/components/ui/bulk-result";
import { BulkResultReport, useReportBulk } from "@/components/ui/bulk-result-report";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { RelativeTime } from "@/lib/date-hydration";
import { toast } from "@/lib/notification-island/toast";

import { ScopedSearchSelect } from "../../builder/inspector/ScopedSearchSelect";
import { triggerMeta } from "../../builder/catalog";
import { acknowledgeRunsAction, bulkRetryAction, listActivityAction, listAttentionAction } from "../actions";
import { runProblem } from "../problems";
import { BULK_RETRY_LIMIT, RUN_STATE_FILTERS, type RetryMode, type RunListItem, type RunListPage, type RunStateFilter } from "../types";
import { BulkRetryDialog } from "./BulkRetryDialog";
import { RunStateBadge, useSubjectText } from "./RunState";
import { useStepLabel } from "./use-step-label";

export const ACTIVITY_FILTER_KEYS = ["workflow", "state", "from", "to", "person"] as const;

export type RunListProps = {
  view: "activity" | "attention";
  initial: RunListPage;
  workflows: { id: string; name: string }[];
};

/** Both tabs: every run, and the failures nobody has dealt with. */
export function RunList({ view, initial, workflows }: RunListProps) {
  const t = useTranslations("features.automations.activity");
  const tl = useTranslations("labels.automations");
  const router = useRouter();
  const stepLabel = useStepLabel();
  const subjectText = useSubjectText();
  const reportBulk = useReportBulk();
  const filters = useUrlFilters(ACTIVITY_FILTER_KEYS);
  const [page, setPage] = useState(initial);
  // A filter change or a refresh sends a new first page.
  const [seen, setSeen] = useState(initial);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  if (seen !== initial) {
    setSeen(initial);
    setPage(initial);
    setSelected(new Set());
  }
  const [retrying, setRetrying] = useState(false);
  const [report, setReport] = useState<BulkResult | null>(null);
  const [pending, startTransition] = useTransition();

  const one = (key: (typeof ACTIVITY_FILTER_KEYS)[number]) => filters.values[key][0];
  const attention = view === "attention";
  const filtered = filters.activeCount > 0;
  const chosen = page.items.filter((item) => selected.has(item.id)).map((item) => item.id);

  const defs: FilterDef<(typeof ACTIVITY_FILTER_KEYS)[number]>[] = [
    {
      key: "workflow",
      kind: "select",
      label: t("filters.automation"),
      options: workflows.map((workflow) => ({ value: workflow.id, label: workflow.name })),
    },
    ...(attention
      ? []
      : [
          {
            key: "state" as const,
            kind: "select" as const,
            label: t("filters.state"),
            options: RUN_STATE_FILTERS.map((value) => ({ value, label: t(`states.${value}`) })),
          },
          { key: "from" as const, kind: "date" as const, label: t("filters.from") },
          { key: "to" as const, kind: "date" as const, label: t("filters.to") },
        ]),
  ];

  function loadMore() {
    startTransition(async () => {
      const input = { workflowId: one("workflow"), cursor: page.nextCursor };
      const result = attention
        ? await listAttentionAction(input)
        : await listActivityAction({
            ...input,
            state: one("state") as RunStateFilter | undefined,
            from: one("from"),
            to: one("to"),
            candidateId: one("person"),
          });
      if (!result.ok) return void toast.error(result.error);
      setPage((current) => ({
        items: [...current.items, ...result.page.items],
        nextCursor: result.page.nextCursor,
      }));
    });
  }

  function retry(mode: RetryMode) {
    startTransition(async () => {
      const result = await bulkRetryAction({ runIds: chosen, mode });
      setRetrying(false);
      if (!result.ok) return void toast.error(result.error);
      setSelected(new Set());
      reportBulk(result.result, setReport);
      router.refresh();
    });
  }

  function acknowledge(ids: string[]) {
    startTransition(async () => {
      const result = await acknowledgeRunsAction(ids);
      if (!result.ok) return void toast.error(result.error);
      toast.success(t("list.acknowledgedToast", { count: result.count }));
      setSelected(new Set());
      router.refresh();
    });
  }

  function toggle(id: string, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on && next.size < BULK_RETRY_LIMIT) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // Failures with one cause read as one group.
  const groups = new Map<string, RunListItem[]>();
  for (const item of page.items) {
    const key = attention ? [item.workflowId, item.step, item.errorCode].join("|") : "";
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const row = (item: RunListItem) => (
    <li key={item.id} className="flex items-start gap-3 px-4 py-3">
      {attention ? (
        <Checkbox
          checked={selected.has(item.id)}
          onCheckedChange={(value) => toggle(item.id, value === true)}
          aria-label={t("list.select", { automation: item.workflowName, subject: subjectText(item.subject) })}
          className="mt-1"
        />
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <RunStateBadge state={item.state} />
          <Link
            href={`/dashboard/automations/runs/${item.id}` as Route}
            className="min-w-0 rounded text-sm font-semibold break-words text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {item.workflowName}
          </Link>
        </div>
        <p className="mt-1 text-[13px] break-words text-soft-ink">
          {item.subject.kind === "record" && item.subject.candidate ? (
            <>
              <Link
                href={`/dashboard/candidates/${item.subject.candidate.id}` as Route}
                className="rounded text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                {item.subject.candidate.name}
              </Link>
              {item.subject.job ? ` · ${item.subject.job.title}` : null}
            </>
          ) : (
            subjectText(item.subject)
          )}
        </p>
        <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-soft-ink">
          <RelativeTime value={item.startedAt} />
          <span>{triggerMeta(item.triggerEvent as never, tl).label}</span>
          {item.step ? <span>{t("list.stoppedAt", { step: stepLabel(item.step) })}</span> : null}
          {item.acknowledged ? (
            <span>
              {item.acknowledged.byName
                ? t("list.acknowledgedBy", { name: item.acknowledged.byName })
                : t("list.acknowledged")}
            </span>
          ) : null}
        </p>
      </div>
    </li>
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-[28px] leading-tight text-near-ink">{t(`${view}.title`)}</h1>
        <p className="mt-1 text-sm text-soft-ink">{t(`${view}.description`)}</p>
        {attention ? null : (
          <Link
            href={`/dashboard/automations/why${one("person") ? `?candidate=${one("person")}` : ""}` as Route}
            className="mt-2 inline-block rounded text-sm font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {t("list.whyNot")}
          </Link>
        )}
      </div>

      <Card className="gap-0 overflow-hidden py-0" aria-busy={filters.pending || pending || undefined}>
        <Filters
          filters={defs}
          values={filters.values}
          onChange={filters.set}
          onClear={filters.clear}
          end={
            attention ? undefined : (
              <div className="w-56 max-w-full">
                <ScopedSearchSelect
                  kind="candidates"
                  value={one("person") ?? ""}
                  onChange={(id) => filters.set("person", id ? [id] : null)}
                  initialItems={[]}
                  placeholder={t("filters.person")}
                  emptyLabel={t("filters.anyone")}
                />
              </div>
            )
          }
        />

        {attention && page.items.length > 0 ? (
          <div
            role="toolbar"
            aria-label={t("list.actions")}
            className="flex flex-wrap items-center gap-2 border-t border-hairline px-4 py-2"
          >
            <label className="flex items-center gap-2 text-small text-near-ink">
              <Checkbox
                checked={chosen.length > 0 && chosen.length === Math.min(page.items.length, BULK_RETRY_LIMIT)}
                onCheckedChange={(value) =>
                  setSelected(new Set(value === true ? page.items.slice(0, BULK_RETRY_LIMIT).map((item) => item.id) : []))
                }
              />
              {t("list.selectAll")}
            </label>
            <span className="text-small text-soft-ink" aria-live="polite">
              {t("list.selected", { count: chosen.length })}
            </span>
            <span className="ms-auto flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={chosen.length === 0 || pending} onClick={() => acknowledge(chosen)}>
                {t("list.acknowledge")}
              </Button>
              <Button type="button" size="sm" disabled={chosen.length === 0 || pending} onClick={() => setRetrying(true)}>
                {t("list.retry")}
              </Button>
            </span>
          </div>
        ) : null}

        {page.items.length === 0 ? (
          <div className="border-t border-hairline">
            <EmptyState
              compact
              title={filtered ? t("list.filteredEmpty") : t(`${view}.empty`)}
              description={filtered ? t("list.filteredEmptyDescription") : t(`${view}.emptyDescription`)}
              action={
                filtered ? (
                  <Button type="button" variant="outline" size="sm" onClick={filters.clear}>
                    {t("list.clearFilters")}
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          [...groups.entries()].map(([key, items]) => {
            const first = items[0]!;
            return (
              <section key={key || "all"} className="border-t border-hairline">
                {attention ? (
                  <h2 className="bg-card-inset px-4 py-2 text-small break-words text-near-ink">
                    <span className="font-semibold">
                      {t("list.group", {
                        count: items.length,
                        automation: first.workflowName,
                        step: first.step ? stepLabel(first.step) : t("kinds.action"),
                      })}
                    </span>
                    <span className="block text-soft-ink">
                      {t(
                        `problems.${runProblem({
                          code: first.errorCode ?? "",
                          category: first.errorCategory,
                          uncertain: first.state === "uncertain",
                        })}.what`,
                      )}
                    </span>
                  </h2>
                ) : null}
                <ul aria-label={attention ? undefined : t("list.label")} className="divide-y divide-hairline">
                  {items.map(row)}
                </ul>
              </section>
            );
          })
        )}

        {page.nextCursor ? (
          <div className="flex justify-center border-t border-hairline p-3">
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={loadMore}>
              {pending ? t("list.loading") : t("list.loadMore")}
            </Button>
          </div>
        ) : null}
      </Card>

      <BulkRetryDialog count={chosen.length} open={retrying} busy={pending} onOpenChange={setRetrying} onStart={retry} />
      {report ? (
        <BulkResultReport
          open
          onOpenChange={(open) => !open && setReport(null)}
          title={t("bulk.resultTitle", { done: report.counts.done, total: report.requested })}
          result={report}
        />
      ) : null}
    </div>
  );
}
