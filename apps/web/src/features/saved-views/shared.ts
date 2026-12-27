/**
 * Saved views: a member's named filter set for the candidates directory or the
 * pipeline. Both screens keep their filters in the URL, so a view is the query
 * string of that URL. Pure and client-safe.
 */

import { CANDIDATE_FILTER_KEYS } from "@/features/filters/candidate-filter";
import { PIPELINE_FILTER_KEYS } from "@/features/pipeline/filter";

export const SAVED_VIEW_SURFACES = ["candidates", "pipeline"] as const;
export type SavedViewSurface = (typeof SAVED_VIEW_SURFACES)[number];

export const SAVED_VIEW_ROUTES: Record<SavedViewSurface, string> = {
  candidates: "/dashboard/candidates",
  pipeline: "/dashboard/pipeline",
};

export const MAX_SAVED_VIEWS_PER_SURFACE = 25;
export const MAX_SAVED_VIEW_NAME_LENGTH = 60;
const MAX_VALUE_LENGTH = 100;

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
};

/** The filter part of a query string for a surface, in a canonical order. */
export function sanitizeViewQuery(surface: SavedViewSurface, search: string): string {
  const source = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const params = new URLSearchParams();
  for (const key of VIEW_PARAMS[surface]) {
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

export type SavedViewItem = { id: string; name: string; query: string };
