/** One scorecard's assessment of one criterion, as stored in `scorecards.criteria`. */
export type ScorecardEntry = {
  /** Set when the entry answers a criterion of a published version. */
  key?: string;
  label: string;
  /** 1 missing, 2 below, 3 meets, 4 strong evidence. Absent: not assessed. */
  rating?: number;
  /** Evidence in the interviewer's own words. */
  note?: string;
  /** The criterion is private in the version it was filled against. */
  private?: boolean;
  /** Free entries sent through the API. */
  score?: number;
};

export const SCORECARD_RATINGS = [1, 2, 3, 4] as const;
export const MAX_SCORECARD_NOTE_LENGTH = 4000;

function entries(criteria: unknown): ScorecardEntry[] {
  return Array.isArray(criteria)
    ? criteria.filter((entry): entry is ScorecardEntry => Boolean(entry) && typeof entry === "object")
    : [];
}

/** Without private criteria (label and note) for a reader without jobs:view. */
export function visibleScorecardEntries(criteria: unknown, seesPrivate: boolean): unknown[] {
  if (!Array.isArray(criteria)) return [];
  if (seesPrivate) return criteria;
  return criteria.filter((entry) => (entry as ScorecardEntry | null)?.private !== true);
}

/** The entries a screen shows: those that answer a criterion. */
export function structuredEntries(criteria: unknown, seesPrivate: boolean): ScorecardEntry[] {
  return entries(visibleScorecardEntries(criteria, seesPrivate)).filter((entry) => Boolean(entry.key));
}
