"use client";

import { useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import { Search } from "lucide-react";

import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import {
  columnPriority,
  DataTableCard,
  DataTableRow,
  dataTable,
  dataTd,
  dataTh,
  FilterBar,
  FilterChip,
  SearchPill,
  TotalLine,
} from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { jobTone } from "@/lib/status-tone";
import { ShortDate } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";
import { JobActionsMenu, type JobActionsPermissions } from "@/features/jobs/JobActionsMenu";
import { JobIdentity } from "@/features/jobs/JobIdentity";
import { canonicalDepartments, departmentKey } from "@/features/jobs/department";
import {
  ANY,
  activeJobFilterCount,
  clearJobFilters,
  JOB_SORTS,
  JOB_STATUSES,
  parseJobFilters,
  withJobFilter,
  type JobListFilterKey,
} from "@/features/jobs/list-filters";
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES, useEnumLabels } from "@/lib/enum-labels";

export type JobRow = {
  id: string;
  title: string;
  slug: string;
  department: string | null;
  location: string | null;
  employmentType: string;
  workplaceType: string;
  status: "draft" | "open" | "closed";
  applicants: number;
  activeApplicants: number;
  hiredApplicants: number;
  newApplicants: number;
  offerApplicants: number;
  openings: number;
  recruiters: { userId: string; name: string; image: string | null }[];
  createdAt: Date;
};

const EMPLOYMENT_OPTIONS: string[] = [...EMPLOYMENT_TYPES];
const WORKPLACE_OPTIONS: string[] = [...WORKPLACE_TYPES];

/** A number column cell: the figure, or a quiet dash when there is nothing to count. */
function Count({
  value,
  tone = "default",
  prefix,
}: {
  value: number;
  tone?: "default" | "new";
  prefix?: string;
}) {
  if (value === 0) {
    return (
      <span className="text-faint-ink">
        <span aria-hidden>–</span>
        <span className="sr-only">0</span>
      </span>
    );
  }
  return (
    <span className={cn("font-medium", tone === "new" ? "text-success-olive" : "text-near-ink")}>
      {prefix}
      {value}
    </span>
  );
}

export function JobsTable({
  jobs,
  boardBase,
  permissions,
}: {
  jobs: JobRow[];
  /** Public board base of the workspace (`getPublicBoardBase`). */
  boardBase: string;
  permissions: JobActionsPermissions;
}) {
  const t = useTranslations("jobs.table");
  const tList = useTranslations("jobs.list");
  const labels = useEnumLabels();
  const router = useRouter();
  const searchParams = useSearchParams();

  const statusLabels: Record<string, string> = { draft: t("draft"), open: t("open"), closed: t("closed") };
  const statusHints: Record<string, string> = {
    draft: tList("notPublished"),
    open: tList("acceptingApplicants"),
    closed: tList("noLongerHiring"),
  };
  const sortLabels: Record<string, string> = {
    recent: t("mostRecent"),
    oldest: t("oldest"),
    applicants: t("mostApplicants"),
    title: t("titleAZ"),
  };

  // "Engineering" and "engineering" are one department.
  const departments = useMemo(() => canonicalDepartments(jobs.map((j) => j.department)), [jobs]);

  // Filters live in the URL (single source of truth). Writes use the History
  // API, which Next syncs into useSearchParams without fetching the page again.
  const urlFilters = useMemo(() => parseJobFilters(searchParams), [searchParams]);
  // A department that no longer exists (stale link) is no filter.
  const filters = useMemo(
    () =>
      urlFilters.dept !== ANY && !departments.some((d) => departmentKey(d) === departmentKey(urlFilters.dept))
        ? { ...urlFilters, dept: ANY }
        : urlFilters,
    [urlFilters, departments],
  );
  const writeParams = useCallback((next: URLSearchParams) => {
    const qs = next.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, []);
  const setFilter = useCallback(
    (key: JobListFilterKey, value: string) =>
      writeParams(withJobFilter(new URLSearchParams(window.location.search), key, value)),
    [writeParams],
  );
  const clearFilters = useCallback(
    () => writeParams(clearJobFilters(new URLSearchParams(window.location.search))),
    [writeParams],
  );

  const statusCounts = useMemo(
    () =>
      Object.fromEntries(JOB_STATUSES.map((key) => [key, jobs.filter((j) => j.status === key).length])) as Record<
        (typeof JOB_STATUSES)[number],
        number
      >,
    [jobs],
  );
  const totalApplicants = jobs.reduce((sum, j) => sum + j.applicants, 0);
  const newApplicants = jobs.reduce((sum, j) => sum + j.newApplicants, 0);

  const filtered = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const base = jobs.filter((j) => {
      if (q) {
        const haystack = [j.title, j.department, j.location].filter(Boolean).join(" ").toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (filters.status !== ANY && j.status !== filters.status) return false;
      if (filters.dept !== ANY && departmentKey(j.department) !== departmentKey(filters.dept)) return false;
      if (filters.type !== ANY && j.employmentType !== filters.type) return false;
      if (filters.workplace !== ANY && j.workplaceType !== filters.workplace) return false;
      return true;
    });

    return [...base].sort((a, b) => {
      if (filters.sort === "title") return a.title.localeCompare(b.title);
      if (filters.sort === "applicants") return b.applicants - a.applicants;
      if (filters.sort === "oldest") return a.createdAt.getTime() - b.createdAt.getTime();
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }, [jobs, filters]);

  const filtersActive = activeJobFilterCount(filters) > 0;

  return (
    <div className="space-y-5">
      {/* Status tiles double as the status filter (DESIGN.md, KPI rows). */}
      <StatTileRow label={tList("overview")}>
        {JOB_STATUSES.map((key) => (
          <StatTile
            key={key}
            kind="status"
            tone={jobTone(key)}
            label={statusLabels[key]}
            value={statusCounts[key]}
            hint={statusHints[key]}
            muted={statusCounts[key] === 0}
            selected={filters.status === key}
            onSelect={() => setFilter("status", filters.status === key ? ANY : key)}
          />
        ))}
        <StatTile
          label={tList("applications")}
          value={totalApplicants}
          muted={totalApplicants === 0}
          hint={newApplicants > 0 ? tList("newThisWeek", { count: newApplicants }) : tList("acrossAllRoles")}
        />
      </StatTileRow>

      <DataTableCard>
        <FilterBar>
          <SearchPill
            value={filters.q}
            onChange={(value) => setFilter("q", value)}
            placeholder={t("search")}
            label={t("search")}
          />
          <FilterChip
            label={t("department")}
            value={filters.dept}
            onChange={(value) => setFilter("dept", value)}
            options={departments}
          />
          <FilterChip
            label={t("type")}
            value={filters.type}
            onChange={(value) => setFilter("type", value)}
            options={EMPLOYMENT_OPTIONS}
            labelMap={Object.fromEntries(EMPLOYMENT_OPTIONS.map((o) => [o, labels.employmentType(o)]))}
          />
          <FilterChip
            label={t("workplace")}
            value={filters.workplace}
            onChange={(value) => setFilter("workplace", value)}
            options={WORKPLACE_OPTIONS}
            labelMap={Object.fromEntries(WORKPLACE_OPTIONS.map((o) => [o, labels.workplaceType(o)]))}
          />
          {filtersActive ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="rounded-full text-soft-ink">
              {t("clear")}
            </Button>
          ) : null}
        </FilterBar>

        <TotalLine
          total={filtered.length}
          noun={t("jobSingular")}
          pluralNoun={t("jobPlural")}
          trailing={
            <FilterChip
              label={t("sort")}
              value={filters.sort}
              onChange={(value) => setFilter("sort", value)}
              options={[...JOB_SORTS]}
              labelMap={sortLabels}
              allValue="recent"
            />
          }
        />

        {filtered.length > 0 ? (
          <div className="overflow-x-auto">
            <table className={cn(dataTable, "min-w-[720px]")}>
              <thead>
                <tr>
                  <th scope="col" className={dataTh}>{t("jobTitle")}</th>
                  <th scope="col" className={dataTh}>{t("status")}</th>
                  <th scope="col" className={cn(dataTh, "text-right")}>{t("activeColumn")}</th>
                  <th scope="col" className={cn(dataTh, "text-right")}>{t("newColumn")}</th>
                  <th scope="col" className={cn(dataTh, columnPriority.lg, "text-right")}>{t("offerColumn")}</th>
                  <th scope="col" className={cn(dataTh, columnPriority.lg, "text-right")}>{t("hiresColumn")}</th>
                  <th scope="col" className={cn(dataTh, columnPriority.lg)}>{t("recruiter")}</th>
                  <th scope="col" className={cn(dataTh, columnPriority.xl)}>{t("created")}</th>
                  <th scope="col" className={dataTh}><span className="sr-only">{t("actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((job) => {
                  const recruiter = job.recruiters[0];
                  const extraRecruiters = job.recruiters.length - 1;
                  return (
                    <DataTableRow
                      key={job.id}
                      onActivate={() => router.push(`/dashboard/jobs/${job.id}` as Route)}
                      className="h-16"
                    >
                      <td className={cn(dataTd, "min-w-64 max-w-0 w-full")}>
                        <Link
                          href={`/dashboard/jobs/${job.id}` as Route}
                          className="group block rounded-[var(--radius-btn)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          <JobIdentity title={job.title} meta={labels.jobMeta(job)} />
                        </Link>
                      </td>
                      <td className={cn(dataTd, "whitespace-nowrap")}>
                        <JobStatusBadge status={job.status} />
                      </td>
                      <td className={cn(dataTd, "whitespace-nowrap text-right text-small tabular-nums")}>
                        {job.activeApplicants > 0 ? (
                          <Link
                            href={`/dashboard/pipeline?jobId=${job.id}` as Route}
                            className="rounded-sm font-medium text-near-ink underline decoration-hairline decoration-2 underline-offset-4 hover:decoration-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                            title={t("candidateCounts", { total: job.applicants, active: job.activeApplicants })}
                          >
                            {job.activeApplicants}
                          </Link>
                        ) : (
                          <Count value={0} />
                        )}
                      </td>
                      <td className={cn(dataTd, "whitespace-nowrap text-right text-small tabular-nums")}>
                        <Count value={job.newApplicants} tone="new" prefix="+" />
                      </td>
                      <td className={cn(dataTd, columnPriority.lg, "whitespace-nowrap text-right text-small tabular-nums")}>
                        <Count value={job.offerApplicants} />
                      </td>
                      <td className={cn(dataTd, columnPriority.lg, "whitespace-nowrap text-right text-small tabular-nums")}>
                        <span className={cn(job.hiredApplicants >= job.openings ? "font-medium text-success-olive" : "text-soft-ink")}>
                          {t("hires", { hired: job.hiredApplicants, openings: job.openings })}
                        </span>
                      </td>
                      <td className={cn(dataTd, columnPriority.lg, "whitespace-nowrap")}>
                        {recruiter ? (
                          <span
                            className="flex items-center gap-2"
                            title={job.recruiters.map((r) => r.name).join(", ")}
                          >
                            <UserAvatar name={recruiter.name} src={recruiter.image} size="sm" />
                            <span className="hidden max-w-32 truncate text-small text-near-ink xl:inline">
                              {recruiter.name}
                            </span>
                            {extraRecruiters > 0 ? (
                              <span className="text-caption tabular-nums text-faint-ink">+{extraRecruiters}</span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-small text-faint-ink">{t("unassigned")}</span>
                        )}
                      </td>
                      <td className={cn(dataTd, columnPriority.xl, "whitespace-nowrap text-small text-soft-ink")}>
                        <ShortDate value={job.createdAt} />
                      </td>
                      <td className={cn(dataTd, "w-12 text-right")}>
                        <JobActionsMenu
                          jobId={job.id}
                          slug={job.slug}
                          jobTitle={job.title}
                          status={job.status}
                          boardBase={boardBase}
                          activeApplications={job.activeApplicants}
                          permissions={permissions}
                        />
                      </td>
                    </DataTableRow>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            variant="filtered"
            icon={Search}
            title={t("noMatches")}
            action={
              filtersActive ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  {t("clearFilters")}
                </Button>
              ) : undefined
            }
          />
        )}
      </DataTableCard>
    </div>
  );
}
