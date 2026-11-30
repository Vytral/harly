import type { PipelineApplication } from "@/features/pipeline/data";
import { isMyApplication } from "@/features/pipeline/ownership-match";
import { isOverSla } from "@/features/pipeline/sla";

export type BoardStatusFilter = "all" | PipelineApplication["status"];

export type BoardFilters = {
  query: string;
  status: BoardStatusFilter;
  hideEmptyColumns: boolean;
  /** Only applications the viewer owns. */
  mine: boolean;
  /** Only active applications past their stage's SLA. */
  overSla: boolean;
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
    mine: params.get("mine") === "1",
    overSla: params.get("stalled") === "1",
  };
}

/** The URL params for a filter state; defaults are omitted. */
export function boardFilterParams(filters: BoardFilters): Record<string, string | null> {
  return {
    q: filters.query.trim() || null,
    status: filters.status === "all" ? null : filters.status,
    hideEmpty: filters.hideEmptyColumns ? "1" : null,
    mine: filters.mine ? "1" : null,
    stalled: filters.overSla ? "1" : null,
  };
}

/**
 * The ownership and SLA filters. Over SLA counts from the last stage move (or
 * the application's creation), like the card's day count.
 */
export function matchesOwnership(
  application: Pick<
    PipelineApplication,
    "ownerId" | "status" | "lastStageMovedAt" | "createdAt" | "slaDays"
  >,
  filters: Pick<BoardFilters, "mine" | "overSla">,
  currentUserId: string,
  { onHiringTeam = false, now = new Date() }: { onHiringTeam?: boolean; now?: Date } = {},
): boolean {
  if (filters.mine && !isMyApplication(application, currentUserId, onHiringTeam)) return false;
  if (
    filters.overSla &&
    !isOverSla({
      status: application.status,
      enteredAt: application.lastStageMovedAt ?? application.createdAt,
      slaDays: application.slaDays,
      now,
    })
  ) {
    return false;
  }
  return true;
}
