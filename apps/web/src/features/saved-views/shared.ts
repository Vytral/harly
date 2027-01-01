/**
 * Saved views: a named filter set for one list. Every list keeps its filters in
 * the URL, so a view is the query string of that URL. A shared view carries only
 * that: whoever opens it gets their own permissions and job scope. Pure and
 * client-safe.
 */

import { CANDIDATE_FILTER_KEYS } from "@/features/filters/candidate-filter";
import { PIPELINE_FILTER_KEYS } from "@/features/pipeline/filter";
import { POOL_FILTER_KEYS } from "@/features/pool/url-filters";
import { TASK_VIEW_KEYS } from "@/features/tasks/url-filters";

export const SAVED_VIEW_SURFACES = ["candidates", "pipeline", "tasks", "pool"] as const;
export type SavedViewSurface = (typeof SAVED_VIEW_SURFACES)[number];

export const SAVED_VIEW_ROUTES: Record<SavedViewSurface, string> = {
  candidates: "/dashboard/candidates",
  pipeline: "/dashboard/pipeline",
  tasks: "/dashboard/tasks",
  pool: "/dashboard/talent-pool",
};

export const MAX_SAVED_VIEWS_PER_SURFACE = 25;
export const MAX_SAVED_VIEW_NAME_LENGTH = 60;
const MAX_VALUE_LENGTH = 100;

/**
 * What stands in a query for a value the reader may not be told: it matches
 * nothing, so the view still means what it meant to them.
 */
export const UNAVAILABLE_VALUE = "\u2047";
/** The same, for keys that only accept ids. */
export const UNAVAILABLE_ID = "00000000-0000-0000-0000-000000000000";

/**
 * Params a view keeps. Anything else (page, the open application, import and
 * trash screens) describes where the user is, not how the list is filtered.
 */
const VIEW_PARAMS: Record<SavedViewSurface, readonly string[]> = {
  candidates: CANDIDATE_FILTER_KEYS,
  pipeline: [
    ...new Set([
      "job",
      "jobId",
      "view",
      "q",
      "stage",
      "status",
      "hideEmpty",
      "mine",
      "stalled",
      ...PIPELINE_FILTER_KEYS,
    ]),
  ],
  tasks: TASK_VIEW_KEYS,
  pool: POOL_FILTER_KEYS,
};

/**
 * The filter part of a query string for a surface, in a canonical order. A
 * shared view drops the free text search: it may hold a person's name.
 */
export function sanitizeViewQuery(
  surface: SavedViewSurface,
  search: string,
  { shared = false }: { shared?: boolean } = {},
): string {
  const source = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const params = new URLSearchParams();
  for (const key of VIEW_PARAMS[surface]) {
    if (shared && key === "q") continue;
    for (const raw of source.getAll(key)) {
      const value = raw.trim().slice(0, MAX_VALUE_LENGTH);
      if (value) params.append(key, value);
    }
  }
  return params.toString();
}

export function normalizeViewName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, MAX_SAVED_VIEW_NAME_LENGTH);
}

export function savedViewHref(surface: SavedViewSurface, query: string): string {
  const route = SAVED_VIEW_ROUTES[surface];
  return query ? `${route}?${query}` : route;
}

export const VIEW_REFERENCE_KINDS = [
  "job",
  "role",
  "dept",
  "stage",
  "tag",
  "skill",
  "source",
  "owner",
  "reason",
] as const;
export type ViewReferenceKind = (typeof VIEW_REFERENCE_KINDS)[number];

/**
 * A filter value that names nothing the reader can see. `value` is only set for
 * readers who see the whole workspace, so it cannot leak.
 */
export type MissingReference = { kind: ViewReferenceKind; value: string | null };

export const SAVED_VIEW_ERRORS = [
  "invalid",
  "name",
  "duplicate",
  "limit",
  "notFound",
  "notAllowed",
  "changed",
  "unavailableFilters",
  "authorGone",
  "failed",
] as const;
export type SavedViewErrorCode = (typeof SAVED_VIEW_ERRORS)[number];

export type SavedViewItem = {
  id: string;
  /** Null when the name may describe something outside the reader's access. */
  name: string | null;
  query: string;
  shared: boolean;
  mine: boolean;
  authorName: string | null;
  /** The author is no longer a member of the workspace. */
  authorGone: boolean;
  /** Changes with every write; sent back so two people cannot overwrite each other. */
  version: string;
  missing: MissingReference[];
  isDefault: boolean;
  /** Rename it or replace its filters. */
  canEdit: boolean;
  canDelete: boolean;
  canShare: boolean;
  canUnshare: boolean;
};
