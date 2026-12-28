/**
 * The jobs list's filters and sort as URL params. One value per key, keys are
 * AND'ed. Pure and client-safe.
 */

import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from "@/lib/enum-labels";

export const JOB_STATUSES = ["draft", "open", "closed"] as const;
/** The first is the default and is not written to the address. */
export const JOB_SORTS = ["recent", "oldest", "applicants", "title"] as const;
export const JOB_FILTER_KEYS = ["q", "status", "dept", "type", "workplace", "sort"] as const;

export type JobSort = (typeof JOB_SORTS)[number];
export type JobFilterKey = (typeof JOB_FILTER_KEYS)[number];

export type JobFilter = {
  q: string;
  status?: (typeof JOB_STATUSES)[number];
  dept?: string;
  type?: (typeof EMPLOYMENT_TYPES)[number];
  workplace?: (typeof WORKPLACE_TYPES)[number];
  sort: JobSort;
};

export type JobParams =
  | URLSearchParams
  | Partial<Record<string, string | readonly string[] | undefined>>;

function first(params: JobParams, key: string): string {
  const raw = params instanceof URLSearchParams ? params.get(key) : [params[key] ?? []].flat()[0];
  return (raw ?? "").trim().slice(0, 100);
}

const oneOf = <T extends string>(values: readonly T[], value: string) =>
  values.find((item) => item === value);

export function parseJobFilter(params: JobParams): JobFilter {
  return {
    q: first(params, "q"),
    status: oneOf(JOB_STATUSES, first(params, "status")),
    dept: first(params, "dept") || undefined,
    type: oneOf(EMPLOYMENT_TYPES, first(params, "type")),
    workplace: oneOf(WORKPLACE_TYPES, first(params, "workplace")),
    sort: oneOf(JOB_SORTS, first(params, "sort")) ?? "recent",
  };
}

export function serializeJobFilter(filter: JobFilter): string {
  const params = new URLSearchParams();
  for (const key of JOB_FILTER_KEYS) {
    const value = filter[key];
    if (value && !(key === "sort" && value === "recent")) params.set(key, value);
  }
  return params.toString();
}
