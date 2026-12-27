/**
 * The talent pool's filters as URL params. Values of one key are OR'ed, keys are
 * AND'ed. Pure and client-safe. All but `source` and `consent`, which are about
 * the pool itself, mean what they mean in the candidate filter.
 */

import { parseCandidateFilter, type CandidateFilter } from "@/features/filters/candidate-filter";

export const POOL_SOURCES = ["applied", "imported", "sourced", "referred"] as const;
export type PoolSource = (typeof POOL_SOURCES)[number];

/** Consent to be kept for future roles: given and current, expired or withdrawn, or never asked. */
export const POOL_CONSENTS = ["live", "ended", "none"] as const;
export type PoolConsent = (typeof POOL_CONSENTS)[number];

const ENGINE_KEYS = [
  "tag",
  "tagMode",
  "skill",
  "role",
  "status",
  "contactedBefore",
  "referred",
] as const satisfies readonly (keyof CandidateFilter)[];

export const POOL_FILTER_KEYS = ["q", "source", "consent", ...ENGINE_KEYS] as const;
export type PoolFilterKey = (typeof POOL_FILTER_KEYS)[number];

export type PoolFilter = {
  q: string;
  source: PoolSource[];
  consent?: PoolConsent;
  /** The part the candidate filter engine answers. */
  candidate: CandidateFilter;
};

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
  const consent = values(params, "consent")[0];
  return {
    q: values(params, "q")[0] ?? "",
    source: POOL_SOURCES.filter((value) => source.includes(value)),
    consent: POOL_CONSENTS.find((value) => value === consent),
    candidate: parseCandidateFilter(
      Object.fromEntries(ENGINE_KEYS.map((key) => [key, values(params, key)])),
    ),
  };
}

/** One key's values as the URL holds them. */
export function poolFilterValues(filter: PoolFilter, key: PoolFilterKey): string[] {
  if (key === "q") return filter.q ? [filter.q] : [];
  if (key === "source") return filter.source;
  if (key === "consent") return filter.consent ? [filter.consent] : [];
  const value = filter.candidate[key];
  if (value === undefined || value === false) return [];
  return value === true ? ["1"] : [value].flat().map(String);
}

export function serializePoolFilter(filter: PoolFilter): string {
  const params = new URLSearchParams();
  for (const key of POOL_FILTER_KEYS) {
    for (const value of poolFilterValues(filter, key)) params.append(key, value);
  }
  return params.toString();
}
