/**
 * The library's filters and sort as URL params, the same ones the hub has
 * always written. Pure and client-safe.
 */

/** Which slice of the library the stat tiles show. The first is the default. */
export const HUB_FOCUSES = ["active", "pending", "expiring", "lapsed", "archived"] as const;
/** The first is the default and is not written to the address. */
export const DOCUMENT_SORTS = ["updated:desc", "updated:asc", "name:asc", "name:desc", "expires:asc", "expires:desc"] as const;
export const DOCUMENT_FILTER_KEYS = ["focus", "q", "category", "signature", "mine", "candidateId", "jobId", "sort"] as const;

export type HubFocus = (typeof HUB_FOCUSES)[number];
export type DocumentSort = (typeof DOCUMENT_SORTS)[number];
export type DocumentFilterKey = (typeof DOCUMENT_FILTER_KEYS)[number];

export type DocumentFilter = {
  focus: HubFocus;
  q: string;
  category?: string;
  signature?: "unsigned" | "pending" | "signed" | "declined" | "expired";
  mine: boolean;
  candidateId?: string;
  jobId?: string;
  sort: DocumentSort;
};

export type DocumentParams =
  | URLSearchParams
  | Partial<Record<string, string | readonly string[] | undefined>>;

const SIGNATURES = ["unsigned", "pending", "signed", "declined", "expired"] as const;

function first(params: DocumentParams, key: string): string {
  const raw = params instanceof URLSearchParams ? params.get(key) : [params[key] ?? []].flat()[0];
  return (raw ?? "").slice(0, 100);
}

const oneOf = <T extends string>(values: readonly T[], value: string) => values.find((item) => item === value);

export function parseDocumentFilter(params: DocumentParams): DocumentFilter {
  const candidateId = first(params, "candidateId") || undefined;
  return {
    focus: oneOf(HUB_FOCUSES, first(params, "focus")) ?? "active",
    q: first(params, "q").trim(),
    category: first(params, "category") || undefined,
    signature: oneOf(SIGNATURES, first(params, "signature")),
    mine: first(params, "mine") === "1",
    candidateId,
    // One linked record at a time; a candidate wins.
    jobId: candidateId ? undefined : first(params, "jobId") || undefined,
    sort: oneOf(DOCUMENT_SORTS, first(params, "sort")) ?? "updated:desc",
  };
}

export function serializeDocumentFilter(filter: DocumentFilter): string {
  const params = new URLSearchParams();
  if (filter.focus !== "active") params.set("focus", filter.focus);
  if (filter.q) params.set("q", filter.q);
  if (filter.category) params.set("category", filter.category);
  if (filter.signature) params.set("signature", filter.signature);
  if (filter.mine) params.set("mine", "1");
  if (filter.candidateId) params.set("candidateId", filter.candidateId);
  if (filter.jobId) params.set("jobId", filter.jobId);
  if (filter.sort !== "updated:desc") params.set("sort", filter.sort);
  return params.toString();
}
