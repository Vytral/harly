/**
 * Where a candidate page was opened from, carried in its URL so the pager
 * (previous / next) walks that same list and "Back" returns to it with its
 * filters. Pure and client-safe: the only place these params are encoded or
 * decoded, so links, the pager and the server page cannot drift apart.
 *
 *   Review queue   /dashboard/candidates/<id>?queue=review&application=<appId>
 *   Directory      /dashboard/candidates/<id>?from=candidates&q=ana&stage=Interview
 *                  (no params at all = the unfiltered directory)
 *   Pipeline       /dashboard/candidates/<id>?from=pipeline&jobId=<job>&stage=<stageId>&q=ana&view=board&application=<appId>
 */

import {
  CANDIDATE_FILTER_KEYS,
  parseCandidateFilter,
  serializeCandidateFilter,
  type CandidateFilterKey,
  type FilterParams,
} from "@/features/filters/candidate-filter";
import { pipelineFilter } from "@/features/pipeline/filter";

export const DIRECTORY_FILTER_KEYS = CANDIDATE_FILTER_KEYS;
export type DirectoryFilterKey = CandidateFilterKey;
/** A key with several values holds an array. */
export type DirectoryOriginFilters = Partial<Record<DirectoryFilterKey, string | string[]>>;

const DIRECTORY_STATUSES = ["active", "hired", "rejected", "withdrawn"] as const;

export type CandidateOrigin =
  | { kind: "review" }
  | { kind: "candidates"; filters: DirectoryOriginFilters }
  | {
      kind: "pipeline";
      jobId: string;
      /** Stage id the list was filtered to. */
      stage?: string;
      q?: string;
      view?: "board";
      /** Board status filter, restored on Back and applied by the pager. */
      status?: "active" | "hired" | "rejected" | "withdrawn";
      /** Board "hide empty columns", restored on Back. */
      hideEmpty?: true;
      /** "My candidates": only applications the user owns. */
      mine?: true;
      /** "No movement": only applications past their stage's SLA. */
      stalled?: true;
      /** The pipeline's other filters, several statuses included. */
      filters?: DirectoryOriginFilters;
    };

export type PipelineOrigin = Extract<CandidateOrigin, { kind: "pipeline" }>;

export type CandidateNavigation = {
  origin: CandidateOrigin;
  /** The application the origin row stood for (queue and pipeline rows). */
  applicationId: string | null;
};

export const REVIEW_ORIGIN: CandidateOrigin = { kind: "review" };
export const DIRECTORY_ORIGIN: CandidateOrigin = { kind: "candidates", filters: {} };

type ParamSource =
  | URLSearchParams
  | Record<string, string | string[] | undefined>
  | null
  | undefined;

const MAX_TEXT = 100;
/** "__all__" and friends are UI sentinels for "no filter", never values. */
const SENTINEL = /^__.*__$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function read(params: ParamSource, key: string): string | undefined {
  if (!params) return undefined;
  const raw =
    params instanceof URLSearchParams
      ? params.get(key)
      : (() => {
          const value = params[key];
          return Array.isArray(value) ? value[0] : value;
        })();
  return raw ?? undefined;
}

function cleanText(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/\s+/g, " ").slice(0, MAX_TEXT);
  if (!trimmed || SENTINEL.test(trimmed)) return undefined;
  return trimmed;
}

function cleanId(value: string | null | undefined): string | undefined {
  const text = cleanText(value);
  return text && UUID.test(text) ? text : undefined;
}

/** Keeps only meaningful directory filters, in a canonical form. */
export function cleanDirectoryFilters(
  input: Partial<Record<DirectoryFilterKey, string | readonly string[] | null | undefined>>,
): DirectoryOriginFilters {
  const params = new URLSearchParams(serializeCandidateFilter(parseCandidateFilter(input)));
  const filters: DirectoryOriginFilters = {};
  for (const key of DIRECTORY_FILTER_KEYS) {
    const [first, ...rest] = params.getAll(key);
    if (first !== undefined) filters[key] = rest.length > 0 ? [first, ...rest] : first;
  }
  return filters;
}

/** Directory origin from the candidates page's own params (or filter state). */
export function directoryOrigin(
  input: ParamSource | Partial<Record<DirectoryFilterKey, string | readonly string[] | null | undefined>>,
): CandidateOrigin {
  const values: Partial<Record<DirectoryFilterKey, string | readonly string[] | undefined>> = {};
  for (const key of DIRECTORY_FILTER_KEYS) {
    values[key] =
      input instanceof URLSearchParams
        ? input.getAll(key)
        : ((input ?? {}) as Record<string, string | string[] | undefined>)[key];
  }
  return { kind: "candidates", filters: cleanDirectoryFilters(values) };
}

/** The filters as repeated params, in canonical order. */
function appendDirectoryFilters(params: URLSearchParams, filters: DirectoryOriginFilters) {
  for (const key of DIRECTORY_FILTER_KEYS) {
    for (const value of [filters[key] ?? []].flat()) params.append(key, value);
  }
}

export function pipelineOrigin(input: {
  jobId: string;
  stage?: string | null;
  q?: string | null;
  view?: string | null;
  status?: string | null;
  hideEmpty?: boolean | string | null;
  mine?: boolean | string | null;
  stalled?: boolean | string | null;
  /** The pipeline's filters as a query string or params. */
  filters?: string | FilterParams;
}): PipelineOrigin {
  const origin: PipelineOrigin = {
    kind: "pipeline",
    jobId: input.jobId,
  };
  const stage = cleanId(input.stage);
  const {
    q: filterQuery,
    status: statuses,
    mine,
    stalled,
    ...others
  } = pipelineFilter(
    typeof input.filters === "string" ? new URLSearchParams(input.filters) : (input.filters ?? {}),
  );
  // One status, "mine" and "no movement" keep the params they have always had.
  const [status, ...moreStatuses] = statuses ?? [];
  const extra = cleanDirectoryFilters(
    Object.fromEntries(
      Object.entries({ ...others, ...(moreStatuses.length > 0 ? { status: statuses } : {}) }).map(
        ([key, value]) => [
          key,
          Array.isArray(value) ? value : value === true ? "1" : String(value),
        ],
      ),
    ),
  );
  if (Object.keys(extra).length > 0) origin.filters = extra;
  const q = cleanText(input.q ?? filterQuery);
  if (stage) origin.stage = stage;
  if (q) origin.q = q;
  if (input.view === "board") origin.view = "board";
  const oneStatus = input.status ?? (moreStatuses.length === 0 ? status : undefined);
  if (oneStatus && (DIRECTORY_STATUSES as readonly string[]).includes(oneStatus)) {
    origin.status = oneStatus as NonNullable<PipelineOrigin["status"]>;
  }
  if (input.hideEmpty === true || input.hideEmpty === "1") origin.hideEmpty = true;
  if (mine || input.mine === true || input.mine === "1") origin.mine = true;
  if (stalled || input.stalled === true || input.stalled === "1") origin.stalled = true;
  return origin;
}

/** Decodes a candidate page's search params. Unknown or bad input = directory. */
export function parseCandidateNavigation(params: ParamSource): CandidateNavigation {
  const applicationId = cleanId(read(params, "application")) ?? null;

  if (read(params, "queue") === "review") {
    return { origin: REVIEW_ORIGIN, applicationId };
  }

  if (read(params, "from") === "pipeline") {
    const jobId = cleanId(read(params, "jobId"));
    if (jobId) {
      return {
        origin: pipelineOrigin({
          jobId,
          stage: read(params, "stage"),
          view: read(params, "view"),
          hideEmpty: read(params, "hideEmpty"),
          filters: params ?? {},
        }),
        applicationId,
      };
    }
    return { origin: DIRECTORY_ORIGIN, applicationId };
  }

  if (read(params, "from") === "candidates") {
    return { origin: directoryOrigin(params), applicationId };
  }

  return { origin: DIRECTORY_ORIGIN, applicationId };
}

/** The origin (and optional application) as a candidate page query string. */
export function candidateNavigationParams(
  origin: CandidateOrigin,
  applicationId?: string | null,
): URLSearchParams {
  const params = new URLSearchParams();
  const application = cleanId(applicationId);
  switch (origin.kind) {
    case "review":
      params.set("queue", "review");
      if (application) params.set("application", application);
      break;
    case "pipeline":
      params.set("from", "pipeline");
      params.set("jobId", origin.jobId);
      if (origin.stage) params.set("stage", origin.stage);
      if (origin.q) params.set("q", origin.q);
      if (origin.view) params.set("view", origin.view);
      if (origin.status) params.set("status", origin.status);
      if (origin.hideEmpty) params.set("hideEmpty", "1");
      if (origin.mine) params.set("mine", "1");
      if (origin.stalled) params.set("stalled", "1");
      appendDirectoryFilters(params, origin.filters ?? {});
      if (application) params.set("application", application);
      break;
    case "candidates": {
      const filters = cleanDirectoryFilters(origin.filters);
      // The unfiltered directory is the default origin: keep its links bare.
      if (Object.keys(filters).length > 0) {
        params.set("from", "candidates");
        appendDirectoryFilters(params, filters);
      }
      // A row filtered by job, stage, status or source stands for one
      // application: open the profile on it.
      if (application) params.set("application", application);
      break;
    }
  }
  return params;
}

function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** A candidate's page, opened from `origin`. */
export function candidateHref(
  candidateId: string,
  origin: CandidateOrigin = DIRECTORY_ORIGIN,
  applicationId?: string | null,
  /** Profile tab to open on (`communication`, `offers`...). */
  tab?: string,
): string {
  const params = candidateNavigationParams(origin, applicationId);
  if (tab) params.set("tab", tab);
  return withQuery(`/dashboard/candidates/${encodeURIComponent(candidateId)}`, params);
}

/** Where "Back" goes: the origin list, with its filters. */
export function originHref(origin: CandidateOrigin): string {
  switch (origin.kind) {
    case "review":
      return "/dashboard/candidates?queue=review";
    case "pipeline": {
      const params = new URLSearchParams({ jobId: origin.jobId });
      if (origin.view) params.set("view", origin.view);
      if (origin.stage) params.set("stage", origin.stage);
      if (origin.q) params.set("q", origin.q);
      if (origin.status) params.set("status", origin.status);
      if (origin.hideEmpty) params.set("hideEmpty", "1");
      if (origin.mine) params.set("mine", "1");
      if (origin.stalled) params.set("stalled", "1");
      appendDirectoryFilters(params, origin.filters ?? {});
      return withQuery("/dashboard/pipeline", params);
    }
    case "candidates": {
      const filters = cleanDirectoryFilters(origin.filters);
      const params = new URLSearchParams();
      appendDirectoryFilters(params, filters);
      return withQuery("/dashboard/candidates", params);
    }
  }
}

/** Translator for `labels.candidates.origin`. */
export type OriginTranslator = (key: string) => string;

/** Short name of the origin list, for "3 of 12 in …" and "Back to …". */
export function originLabel(origin: CandidateOrigin, t: OriginTranslator): string {
  switch (origin.kind) {
    case "review":
      return t("review");
    case "pipeline":
      return t("pipeline");
    case "candidates":
      return Object.keys(cleanDirectoryFilters(origin.filters)).length > 0
        ? t("filteredCandidates")
        : t("candidates");
  }
}

export function originBackLabel(origin: CandidateOrigin, t: OriginTranslator): string {
  switch (origin.kind) {
    case "review":
      return t("backToReview");
    case "pipeline":
      return t("backToPipeline");
    case "candidates":
      return t("backToCandidates");
  }
}
