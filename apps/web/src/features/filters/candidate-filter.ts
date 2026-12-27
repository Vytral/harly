import { STAGE_KINDS, type StageKind } from "@harly/db/stage-kind";

/**
 * The candidate filter and its URL form. Pure and client-safe. A multi-value
 * field repeats its key (`?stage=a&stage=b`): values of one field are OR'ed,
 * fields are AND'ed. Property names are the URL keys, and the keys the
 * directory has always used (`q`, `dept`, `role`, `stage`, `status`, `source`,
 * `tag`, `mine`, `stalled`, `sort`) keep their meaning, so old links and saved
 * views parse unchanged. `page` is ignored: the list is paged by cursor.
 */

export const APPLICATION_STATUSES = ["active", "hired", "rejected", "withdrawn"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const CANDIDATE_SORTS = ["recent", "oldest", "modified", "name"] as const;
export type CandidateSort = (typeof CANDIDATE_SORTS)[number];

export const FOLLOW_UP_VALUES = ["due", "set", "none"] as const;
export type FollowUpValue = (typeof FOLLOW_UP_VALUES)[number];

export type CandidateFilter = {
  q?: string;
  /** Job department. */
  dept?: string[];
  /** Job title. */
  role?: string[];
  /** Job id. */
  job?: string[];
  stageKind?: StageKind[];
  /** Stage name, kept for old links. */
  stage?: string[];
  status?: ApplicationStatus[];
  /** `me`, `none` or a user id. */
  owner?: string[];
  source?: string[];
  tag?: string[];
  tagMode?: "any" | "all";
  skill?: string[];
  /** Rejection reason code. */
  reason?: string[];
  /** `YYYY-MM-DD`, inclusive. */
  appliedFrom?: string;
  appliedTo?: string;
  stageDaysOver?: number;
  /** `YYYY-MM-DD`: nothing sent to them on or after that day. */
  contactedBefore?: string;
  followUp?: FollowUpValue;
  inPool?: boolean;
  referred?: boolean;
  mine?: boolean;
  stalled?: boolean;
  sort?: CandidateSort;
  /** Values of fields added through a field registry, by key. */
  custom?: Record<string, string[]>;
};

export type CandidateFilterKey = Exclude<keyof CandidateFilter, "custom">;

const MAX_TEXT = 100;
const MAX_VALUE = 200;
const MAX_VALUES = 50;
/** "__all__" and friends are UI sentinels for "no filter", never values. */
const SENTINEL = /^__.*__$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

type Field =
  | { kind: "list"; accept?: (value: string) => boolean }
  | { kind: "one"; accept: (value: string) => boolean }
  | { kind: "flag" };

const oneOf = (values: readonly string[]) => (value: string) => values.includes(value);

/** How each key is read from the URL. Order is the canonical serialization order. */
export const CANDIDATE_FILTER_FIELDS: Record<CandidateFilterKey, Field> = {
  q: { kind: "one", accept: () => true },
  dept: { kind: "list" },
  role: { kind: "list" },
  job: { kind: "list", accept: (value) => UUID.test(value) },
  stageKind: { kind: "list", accept: oneOf(STAGE_KINDS) },
  stage: { kind: "list" },
  status: { kind: "list", accept: oneOf(APPLICATION_STATUSES) },
  owner: { kind: "list" },
  source: { kind: "list" },
  tag: { kind: "list" },
  tagMode: { kind: "one", accept: oneOf(["all"]) },
  skill: { kind: "list" },
  reason: { kind: "list" },
  appliedFrom: { kind: "one", accept: isDay },
  appliedTo: { kind: "one", accept: isDay },
  stageDaysOver: { kind: "one", accept: (value) => /^\d{1,4}$/.test(value) },
  contactedBefore: { kind: "one", accept: isDay },
  followUp: { kind: "one", accept: oneOf(FOLLOW_UP_VALUES) },
  inPool: { kind: "flag" },
  referred: { kind: "flag" },
  mine: { kind: "flag" },
  stalled: { kind: "flag" },
  sort: { kind: "one", accept: oneOf(["oldest", "modified", "name"]) },
};

export const CANDIDATE_FILTER_KEYS = Object.keys(CANDIDATE_FILTER_FIELDS) as CandidateFilterKey[];

export type FilterParams =
  | URLSearchParams
  | Partial<Record<string, string | readonly string[] | null | undefined>>;

function rawValues(params: FilterParams, key: string): string[] {
  if (params instanceof URLSearchParams) return params.getAll(key);
  const value = params[key];
  if (value === undefined || value === null) return [];
  return typeof value === "string" ? [value] : [...value];
}

function cleanValues(values: string[], max: number): string[] {
  const cleaned = values
    .map((value) => value.trim().replace(/\s+/g, " ").slice(0, max))
    .filter((value) => value !== "" && !SENTINEL.test(value));
  return [...new Set(cleaned)].slice(0, MAX_VALUES);
}

/**
 * Reads a filter from URL params. Unknown keys and invalid values are dropped.
 * `customKeys` are the keys of a field registry.
 */
export function parseCandidateFilter(
  params: FilterParams,
  customKeys: readonly string[] = [],
): CandidateFilter {
  const filter: Record<string, unknown> = {};
  for (const key of CANDIDATE_FILTER_KEYS) {
    const field = CANDIDATE_FILTER_FIELDS[key];
    const values = cleanValues(rawValues(params, key), key === "q" ? MAX_TEXT : MAX_VALUE);
    if (field.kind === "flag") {
      if (values.includes("1")) filter[key] = true;
      continue;
    }
    const accepted = field.accept ? values.filter(field.accept) : values;
    if (accepted.length === 0) continue;
    if (field.kind === "list") filter[key] = accepted;
    else filter[key] = key === "stageDaysOver" ? Number(accepted[0]) : accepted[0];
  }
  const custom: Record<string, string[]> = {};
  for (const key of customKeys) {
    const values = cleanValues(rawValues(params, key), MAX_VALUE);
    if (values.length > 0) custom[key] = values;
  }
  if (Object.keys(custom).length > 0) filter.custom = custom;
  return filter as CandidateFilter;
}

/** The canonical query string; `parseCandidateFilter` reads it back. */
export function serializeCandidateFilter(filter: CandidateFilter): string {
  const params = new URLSearchParams();
  for (const key of CANDIDATE_FILTER_KEYS) {
    const value = filter[key];
    if (value === undefined || value === false || value === "") continue;
    if (key === "sort" && value === "recent") continue;
    if (key === "tagMode" && value === "any") continue;
    if (value === true) params.append(key, "1");
    else for (const item of Array.isArray(value) ? value : [value]) params.append(key, String(item));
  }
  for (const [key, values] of Object.entries(filter.custom ?? {})) {
    for (const value of values) params.append(key, value);
  }
  return params.toString();
}

/** Filters that narrow which application a candidate is listed for. */
const APPLICATION_KEYS = [
  "dept",
  "role",
  "job",
  "stageKind",
  "stage",
  "status",
  "owner",
  "source",
  "reason",
  "appliedFrom",
  "appliedTo",
  "stageDaysOver",
  "followUp",
  "mine",
  "stalled",
] as const satisfies readonly CandidateFilterKey[];

export function hasApplicationFilters(filter: CandidateFilter): boolean {
  return APPLICATION_KEYS.some((key) => {
    const value = filter[key];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;
  });
}
