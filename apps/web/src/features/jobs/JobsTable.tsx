"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";

import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/button";
import { DataTable, DataTableCard, FilterChip, type Column, type Sort } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { usePagedRows } from "@/components/ui/use-paged-rows";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { JobActionsMenu, type JobActionsPermissions } from "@/features/jobs/JobActionsMenu";
import { JobIdentity } from "@/features/jobs/JobIdentity";
import type { JobPage, JobRow } from "@/features/jobs/list";
import { loadJobsPageAction } from "@/features/jobs/list-actions";
import {
  JOB_FILTER_KEYS,
  JOB_SORTS,
  JOB_STATUSES,
  parseJobFilter,
  serializeJobFilter,
  type JobFilterKey,
  type JobSort,
} from "@/features/jobs/list-filter";
import { ShortDate } from "@/lib/date-hydration";
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, useEnumLabels } from "@/lib/enum-labels";

const SORT_KEY = ["sort"] as const;

/** How the sort chosen in the filter bar reads on a column header. */
const COLUMN_SORT: Record<JobSort, Sort> = {
  recent: { key: "created", dir: "desc" },
  oldest: { key: "created", dir: "asc" },
  applicants: { key: "applicants", dir: "desc" },
  title: { key: "title", dir: "asc" },
};

export function JobsTable({
  page,
  departments,
  boardBase,
  permissions,
}: {
  page: JobPage;
  /** One entry per department the viewer can see. */
  departments: string[];
  /** Public board base of the workspace (`getPublicBoardBase`). */
  boardBase: string;
  permissions: JobActionsPermissions;
}) {
  const t = useTranslations("jobs.table");
  const labels = useEnumLabels();
  const router = useRouter();
  const searchParams = useSearchParams();
  const url = useUrlFilters<JobFilterKey>(JOB_FILTER_KEYS, { preserve: SORT_KEY });
  const filter = useMemo(() => parseJobFilter(new URLSearchParams(searchParams.toString())), [searchParams]);
  const search = serializeJobFilter(filter);
  const list = usePagedRows(page, search, {
    load: loadJobsPageAction,
    rowId: (job) => job.id,
    couldNotLoad: t("couldNotLoad"),
  });

  const select = (
    key: JobFilterKey,
    label: string,
    values: readonly string[],
    text: (value: string) => string,
  ): FilterDef<JobFilterKey> => ({
    key,
    label,
    kind: "select",
    // What is chosen is listed even when no job has it now.
    options: [...new Set([...values, ...url.values[key]])].map((value) => ({ value, label: text(value) })),
  });
  const filterDefs: FilterDef<JobFilterKey>[] = [
    select("status", t("status"), JOB_STATUSES, (value) => t(value as "draft" | "open" | "closed")),
    select("dept", t("department"), departments, (value) => value),
    select("type", t("type"), EMPLOYMENT_TYPES, (value) => labels.employmentType(value)),
    select("workplace", t("workplace"), WORKPLACE_TYPES, (value) => labels.workplaceType(value)),
  ];

  const href = (job: JobRow) => `/dashboard/jobs/${job.id}` as Route;

  const identity = (job: JobRow) => (
    <Link
      href={href(job)}
      className="group block min-w-0 max-w-[360px] rounded-[var(--radius-btn)] py-2 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <JobIdentity title={job.title} department={job.department} location={job.location} />
    </Link>
  );

  const pending = (job: JobRow) => (
    // Two short lines where the table is narrow, one where there is room.
    <span className="inline-flex flex-wrap items-center gap-x-2 *:whitespace-nowrap">
      {job.activeApplicants > 0 ? (
        <Link
          href={`/dashboard/pipeline?jobId=${job.id}` as Route}
          className="inline-flex min-h-6 items-center text-[13.5px] font-medium text-near-ink underline decoration-hairline decoration-2 underline-offset-4 outline-none hover:decoration-near-ink focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          {t("active", { count: job.activeApplicants })}
        </Link>
      ) : (
        <span className="text-[13.5px] text-soft-ink">{t("nonePending")}</span>
      )}
      {job.newApplicants > 0 ? (
        <span className="text-[11.5px] font-medium text-success-olive">
          {t("newCandidates", { count: job.newApplicants })}
        </span>
      ) : null}
    </span>
  );

  const actions = (job: JobRow) => (
    <JobActionsMenu
      jobId={job.id}
      slug={job.slug}
      jobTitle={job.title}
      status={job.status}
      boardBase={boardBase}
      activeApplications={job.activeApplicants}
      permissions={permissions}
    />
  );

  const columns: Column<JobRow>[] = [
    { id: "title", header: t("jobTitle"), sortKey: "title", cell: identity },
    {
      id: "created",
      header: t("created"),
      sortKey: "created",
      priority: "lg",
      cell: (job) => (
        <span className="whitespace-nowrap text-[13.5px] text-near-ink">
          <ShortDate value={job.createdAt} />
        </span>
      ),
    },
    {
      id: "type",
      header: t("type"),
      priority: "lg",
      cell: (job) => (
        <span className="whitespace-nowrap text-[13px] text-soft-ink">
          {[labels.employmentType(job.employmentType), labels.distinctWorkplace(job)].filter(Boolean).join(" · ")}
        </span>
      ),
    },
    { id: "pending", header: t("pendingCandidates"), cell: pending },
    {
      id: "candidates",
      header: t("candidates"),
      sortKey: "applicants",
      priority: "xl",
      cell: (job) => (
        <span className="whitespace-nowrap">
          <span
            className="inline-flex items-center rounded-full bg-card-inset px-2.5 py-1 text-[12px] font-medium tabular-nums text-near-ink"
            title={t("candidateCounts", { total: job.applicants, active: job.activeApplicants })}
          >
            {job.activeApplicants}/{job.applicants}
            <span className="sr-only">{t("candidatesActive")}</span>
          </span>
          <span className="ml-2 text-[12px] tabular-nums text-soft-ink">
            {t("hired", { hired: job.hiredApplicants, openings: job.openings })}
          </span>
        </span>
      ),
    },
    { id: "status", header: t("status"), cell: (job) => <JobStatusBadge status={job.status} /> },
    { id: "actions", header: <span className="sr-only">{t("actions")}</span>, align: "end", cell: actions },
  ];

  return (
    <DataTableCard>
      <Filters
        search={{ key: "q", label: t("search"), placeholder: t("search"), debounceMs: 350 }}
        filters={filterDefs}
        values={url.values}
        onChange={url.set}
        onClear={url.clear}
        end={
          <FilterChip
            label={t("sort")}
            value={filter.sort}
            onChange={(value) => url.set("sort", value === "recent" ? null : value)}
            options={[...JOB_SORTS]}
            labelMap={{
              recent: t("mostRecent"),
              oldest: t("oldest"),
              applicants: t("mostApplicants"),
              title: t("titleAZ"),
            }}
            allValue="recent"
          />
        }
      />

      <p className="border-t border-hairline px-4 py-3 text-[13px] text-soft-ink" aria-live="polite">
        {t("total")} <span className="tabular-nums text-near-ink">{t("items", { count: page.total })}</span>
      </p>

      <DataTable
        label={t("tableLabel")}
        rows={list.rows}
        rowId={(job) => job.id}
        rowLabel={(job) => job.title}
        columns={columns}
        sort={COLUMN_SORT[filter.sort]}
        onRowClick={(job) => router.push(href(job))}
        loading={url.pending || list.loading}
        loadMore={{ hasMore: list.hasMore, loading: list.loading, onLoadMore: list.loadMore }}
        renderMobileRow={(job) => (
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              {identity(job)}
              <p className="flex flex-wrap items-center gap-2">
                <JobStatusBadge status={job.status} />
                {pending(job)}
              </p>
            </div>
            {actions(job)}
          </div>
        )}
        empty={
          <EmptyState
            variant="filtered"
            icon={Search}
            title={t("noMatches")}
            description={t("noMatchesDescription")}
            action={
              url.activeCount > 0 ? (
                <Button variant="outline" size="sm" onClick={url.clear}>
                  {t("clearFilters")}
                </Button>
              ) : undefined
            }
          />
        }
      />
    </DataTableCard>
  );
}
