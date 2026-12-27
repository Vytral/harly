/**
 * The talent pool's filters as URL params. Values of one key are OR'ed, keys are
 * AND'ed. Pure and client-safe.
 */

export const POOL_SOURCES = ["applied", "imported", "sourced", "referred"] as const;
export type PoolSource = (typeof POOL_SOURCES)[number];

export const POOL_FILTER_KEYS = ["q", "source", "tag", "skill"] as const;
export type PoolFilterKey = (typeof POOL_FILTER_KEYS)[number];

export type PoolFilter = { q: string; source: PoolSource[]; tag: string[]; skill: string[] };

const MAX_VALUES = 50;

export type PoolParams =
  | URLSearchParams
  | Partial<Record<string, string | readonly string[] | undefined>>;

function values(params: PoolParams, key: string): string[] {
  const raw = params instanceof URLSearchParams ? params.getAll(key) : [params[key] ?? []].flat();
  return [...new Set(raw.map((item) => item.trim().slice(0, 100)).filter(Boolean))].slice(0, MAX_VALUES);
}

export function parsePoolFilter(params: PoolParams): PoolFilter {
  const source = values(params, "source");
  return {
    q: values(params, "q")[0] ?? "",
    source: POOL_SOURCES.filter((value) => source.includes(value)),
    tag: values(params, "tag"),
    skill: values(params, "skill"),
  };
}

export function serializePoolFilter(filter: PoolFilter): string {
  const params = new URLSearchParams();
  for (const key of POOL_FILTER_KEYS) {
    for (const value of [filter[key]].flat()) if (value) params.append(key, value);
  }
  return params.toString();
}
