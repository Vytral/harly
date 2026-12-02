import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from "@/lib/enum-labels";

/**
 * The jobs list keeps its filters in the URL (`?status=open&dept=Sales`), so a
 * link lands on a filtered list and a reload keeps it. The helpers are pure:
 * the table reads them from `useSearchParams` and writes with the History API.
 */
export const JOB_STATUSES = ["draft", "open", "closed"] as const;
export const JOB_SORTS = ["recent", "oldest", "applicants", "title"] as const;

export type JobStatusFilter = (typeof JOB_STATUSES)[number];
export type JobSort = (typeof JOB_SORTS)[number];

/** Neutral value of every filter ("no filter"): the data-table kit's `FILTER_ALL`, never written to the URL. */
export const ANY = "__all__";

export type JobListFilters = {
  q: string;
  status: JobStatusFilter | typeof ANY;
  dept: string;
  type: string;
  workplace: string;
  sort: JobSort;
};

export type JobListFilterKey = keyof JobListFilters;

export const DEFAULT_JOB_SORT: JobSort = "recent";

const isOneOf = <T extends string>(list: readonly T[], value: string | null): value is T =>
  value !== null && (list as readonly string[]).includes(value);

export function parseJobFilters(params: URLSearchParams): JobListFilters {
  const status = params.get("status");
  const type = params.get("type");
  const workplace = params.get("workplace");
  const sort = params.get("sort");
  return {
    q: params.get("q") ?? "",
    status: isOneOf(JOB_STATUSES, status) ? status : ANY,
    dept: params.get("dept")?.trim() || ANY,
    type: isOneOf(EMPLOYMENT_TYPES, type) ? type : ANY,
    workplace: isOneOf(WORKPLACE_TYPES, workplace) ? workplace : ANY,
    sort: isOneOf(JOB_SORTS, sort) ? sort : DEFAULT_JOB_SORT,
  };
}

/** A copy of `params` with one filter set; the neutral value removes the key. */
export function withJobFilter(params: URLSearchParams, key: JobListFilterKey, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  const neutral = key === "q" ? "" : key === "sort" ? DEFAULT_JOB_SORT : ANY;
  if (value === neutral || (key === "q" && value.trim() === "")) next.delete(key);
  else next.set(key, value);
  return next;
}

/** A copy of `params` without any list filter (the sort stays). */
export function clearJobFilters(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ["q", "status", "dept", "type", "workplace"] as const) next.delete(key);
  return next;
}

export function activeJobFilterCount(filters: JobListFilters): number {
  return [
    filters.q.trim() !== "",
    filters.status !== ANY,
    filters.dept !== ANY,
    filters.type !== ANY,
    filters.workplace !== ANY,
  ].filter(Boolean).length;
}
