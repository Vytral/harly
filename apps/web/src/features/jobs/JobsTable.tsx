"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { Search } from "lucide-react";

import { JobStatusBadge } from "@/components/ui/StatusBadge";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import {
  JobActionsMenu,
  type JobActionsPermissions,
} from "@/features/jobs/JobActionsMenu";
import { Button } from "@/components/ui/button";
import {
  columnPriority,
  DataTableCard,
  DataTableRow,
  dataTable,
  dataTd,
  dataTh,
  FILTER_ALL,
  FilterBar,
  FilterChip,
  SearchPill,
  TotalLine,
} from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { jobTone } from "@/lib/status-tone";
import { ShortDate } from "@/lib/date-hydration";
import { JobIdentity } from "@/features/jobs/JobIdentity";
import { canonicalDepartments, departmentKey } from "@/features/jobs/department";
import {
  EMPLOYMENT_TYPES,
  WORKPLACE_TYPES,
  useEnumLabels,
} from "@/lib/enum-labels";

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
  openings: number;
  createdAt: Date;
};

type SortKey = "recent" | "oldest" | "applicants" | "title";

const STATUS_OPTIONS = ["draft", "open", "closed"] as const;
const EMPLOYMENT_OPTIONS: string[] = [...EMPLOYMENT_TYPES];
const WORKPLACE_OPTIONS: string[] = [...WORKPLACE_TYPES];

const SORT_OPTIONS = ["recent", "oldest", "applicants", "title"];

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
  const statusLabels = { draft: t("draft"), open: t("open"), closed: t("closed") };
  const statusHints = { draft: tList("notPublished"), open: tList("acceptingApplicants"), closed: tList("noLongerHiring") };
  const sortLabels = { recent: t("mostRecent"), oldest: t("oldest"), applicants: t("mostApplicants"), title: t("titleAZ") };
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string>(FILTER_ALL);
  const [dept, setDept] = useState(FILTER_ALL);
  const [employment, setEmployment] = useState(FILTER_ALL);
  const [workplace, setWorkplace] = useState(FILTER_ALL);
  const [sortKey, setSortKey] = useState<SortKey>("recent");

  // "Engineering" and "engineering" are one department.
  const departments = useMemo(
    () => canonicalDepartments(jobs.map((j) => j.department)),
    [jobs],
  );

  const statusCounts = useMemo(
    () => Object.fromEntries(STATUS_OPTIONS.map((key) => [key, jobs.filter((j) => j.status === key).length])) as Record<JobRow["status"], number>,
    [jobs],
  );
  const totalApplicants = jobs.reduce((sum, j) => sum + j.applicants, 0);
  const newApplicants = jobs.reduce((sum, j) => sum + j.newApplicants, 0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = jobs.filter((j) => {
      if (q) {
        const haystack = [j.title, j.department, j.location]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (status !== FILTER_ALL && j.status !== status) return false;
      if (dept !== FILTER_ALL && departmentKey(j.department) !== departmentKey(dept)) return false;
      if (employment !== FILTER_ALL && j.employmentType !== employment)
        return false;
      if (workplace !== FILTER_ALL && j.workplaceType !== workplace) return false;
      return true;
    });

    return [...base].sort((a, b) => {
      if (sortKey === "title") return a.title.localeCompare(b.title);
      if (sortKey === "applicants") return b.applicants - a.applicants;
      if (sortKey === "oldest")
        return a.createdAt.getTime() - b.createdAt.getTime();
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }, [jobs, query, status, dept, employment, workplace, sortKey]);

  const filtersActive =
    status !== FILTER_ALL ||
    dept !== FILTER_ALL ||
    employment !== FILTER_ALL ||
    workplace !== FILTER_ALL ||
    query.trim() !== "";

  function clearFilters() {
    setQuery("");
    setStatus(FILTER_ALL);
    setDept(FILTER_ALL);
    setEmployment(FILTER_ALL);
    setWorkplace(FILTER_ALL);
  }

  return (
    <div className="space-y-5">
      {/* Status tiles double as the status filter (DESIGN.md, KPI rows). */}
      <StatTileRow label={tList("overview")}>
        {STATUS_OPTIONS.map((key) => (
          <StatTile
            key={key}
            kind="status"
            tone={jobTone(key)}
            label={statusLabels[key]}
            value={statusCounts[key]}
            hint={statusHints[key]}
            muted={statusCounts[key] === 0}
            selected={status === key}
            onSelect={() => setStatus(status === key ? FILTER_ALL : key)}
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
          <SearchPill value={query} onChange={setQuery} placeholder={t("search")} label={t("search")} />
          <FilterChip
            label={t("status")}
            value={status}
            onChange={setStatus}
            options={[...STATUS_OPTIONS]}
            labelMap={statusLabels}
          />
          <FilterChip
            label={t("department")}
            value={dept}
            onChange={setDept}
            options={departments}
          />
          <FilterChip
            label={t("type")}
            value={employment}
            onChange={setEmployment}
            options={EMPLOYMENT_OPTIONS}
            labelMap={Object.fromEntries(
              EMPLOYMENT_OPTIONS.map((o) => [o, labels.employmentType(o)]),
            )}
          />
          <FilterChip
            label={t("workplace")}
            value={workplace}
            onChange={setWorkplace}
            options={WORKPLACE_OPTIONS}
            labelMap={Object.fromEntries(
              WORKPLACE_OPTIONS.map((o) => [o, labels.workplaceType(o)]),
            )}
          />
          {filtersActive ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="rounded-full text-soft-ink">
              {t("clear")}
            </Button>
          ) : null}
          <FilterChip
            className="sm:ml-auto"
            label={t("sort")}
            value={sortKey}
            onChange={(v) => setSortKey(v as SortKey)}
            options={SORT_OPTIONS}
            labelMap={sortLabels}
            allValue="recent"
          />
        </FilterBar>

        <TotalLine total={filtered.length} noun={t("jobSingular")} pluralNoun={t("jobPlural")} />

        {filtered.length > 0 ? (
          <div className="overflow-x-auto">
            <table className={dataTable}>
              <thead>
                <tr>
                  <th scope="col" className={dataTh}>{t("jobTitle")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.xl}`}>{t("created")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.xl}`}>{t("type")}</th>
                  <th scope="col" className={dataTh}>{t("pendingCandidates")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.lg}`}>{t("candidates")}</th>
                  <th scope="col" className={dataTh}>{t("status")}</th>
                  <th scope="col" className={dataTh}><span className="sr-only">{t("actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((job) => (
                  <DataTableRow key={job.id} onActivate={() => router.push(`/dashboard/jobs/${job.id}` as Route)}>
                    <td className={`${dataTd} min-w-56`}>
                      <Link
                        href={`/dashboard/jobs/${job.id}` as Route}
                        className="group block rounded-[var(--radius-btn)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                      >
                        <JobIdentity title={job.title} department={job.department} location={job.location} />
                      </Link>
                    </td>
                    <td className={`${dataTd} ${columnPriority.xl} whitespace-nowrap text-small text-near-ink`}>
                      <ShortDate value={job.createdAt} />
                    </td>
                    <td className={`${dataTd} ${columnPriority.xl} whitespace-nowrap text-small text-soft-ink`}>
                      {[labels.employmentType(job.employmentType), labels.distinctWorkplace(job)]
                        .filter(Boolean)
                        .join(" · ")}
                    </td>
                    <td className={`${dataTd} whitespace-nowrap`}>
                      {job.activeApplicants > 0 ? (
                        <Link
                          href={`/dashboard/pipeline?jobId=${job.id}` as Route}
                          className="text-small font-medium text-near-ink underline decoration-hairline decoration-2 underline-offset-4 hover:decoration-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          {t("active", { count: job.activeApplicants })}
                        </Link>
                      ) : (
                        <span className="text-small text-faint-ink">{t("nonePending")}</span>
                      )}
                      {job.newApplicants > 0 ? (
                        <span className="ml-2 text-caption font-medium text-success-olive">
                          {t("newCandidates", { count: job.newApplicants })}
                        </span>
                      ) : null}
                    </td>
                    <td className={`${dataTd} ${columnPriority.lg} whitespace-nowrap text-small tabular-nums`}>
                      <span
                        className="text-near-ink"
                        title={t("candidateCounts", { total: job.applicants, active: job.activeApplicants })}
                      >
                        {job.activeApplicants}/{job.applicants}
                        <span className="sr-only">{t("candidatesActive")}</span>
                      </span>
                      <span className="ml-2 text-soft-ink">
                        {t("hired", { hired: job.hiredApplicants, openings: job.openings })}
                      </span>
                    </td>
                    <td className={dataTd}>
                      <JobStatusBadge status={job.status} />
                    </td>
                    <td className={`${dataTd} w-12 text-right`}>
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
                ))}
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
