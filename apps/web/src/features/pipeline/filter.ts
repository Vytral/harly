import {
  parseCandidateFilter,
  serializeCandidateFilter,
  type CandidateFilter,
  type CandidateFilterKey,
  type FilterParams,
} from "@/features/filters/candidate-filter";

/**
 * The shared candidate filter as the pipeline reads it. The job comes from the
 * page, `stage` in a pipeline URL is the id of the list's stage tab, and the
 * column order is the only order, so those keys are not filters here.
 */
export const PIPELINE_FILTER_KEYS = [
  "q",
  "status",
  "owner",
  "source",
  "tag",
  "tagMode",
  "skill",
  "reason",
  "appliedFrom",
  "appliedTo",
  "stageDaysOver",
  "contactedBefore",
  "followUp",
  "inPool",
  "referred",
  "mine",
  "stalled",
] as const satisfies readonly CandidateFilterKey[];

export function pipelineFilter(params: FilterParams): CandidateFilter {
  const all = parseCandidateFilter(params);
  return Object.fromEntries(
    PIPELINE_FILTER_KEYS.flatMap((key) => (all[key] === undefined ? [] : [[key, all[key]]])),
  ) as CandidateFilter;
}

/** The canonical query string of the pipeline's filters; empty without any. */
export function pipelineSearch(params: FilterParams): string {
  return serializeCandidateFilter(pipelineFilter(params));
}
