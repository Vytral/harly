import type { PipelineApplication } from "@/features/pipeline/data";

export type BoardStatusFilter = "all" | PipelineApplication["status"];

export type BoardFilters = {
  query: string;
  status: BoardStatusFilter;
  hideEmptyColumns: boolean;
};

const STATUSES: readonly PipelineApplication["status"][] = [
  "active",
  "hired",
  "rejected",
  "withdrawn",
];

type ParamSource = { get(name: string): string | null };

/**
 * The board's filters as they live in the URL: `q`, `status` and `hideEmpty=1`.
 * Anything unknown falls back to the default, so a hand-edited link never
 * breaks the board.
 */
export function parseBoardFilters(params: ParamSource): BoardFilters {
  const status = params.get("status");
  return {
    query: (params.get("q") ?? "").slice(0, 100),
    status: STATUSES.includes(status as PipelineApplication["status"])
      ? (status as PipelineApplication["status"])
      : "all",
    hideEmptyColumns: params.get("hideEmpty") === "1",
  };
}

/** The URL params for a filter state; defaults are omitted. */
export function boardFilterParams(filters: BoardFilters): Record<string, string | null> {
  return {
    q: filters.query.trim() || null,
    status: filters.status === "all" ? null : filters.status,
    hideEmpty: filters.hideEmptyColumns ? "1" : null,
  };
}
