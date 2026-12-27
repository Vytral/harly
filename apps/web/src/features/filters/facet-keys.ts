/** Filters whose options come from the database. Client-safe. */
export const FACET_KEYS = [
  "dept",
  "role",
  "job",
  "stage",
  "source",
  "tag",
  "skill",
  "owner",
  "reason",
] as const;

export type FacetKey = (typeof FACET_KEYS)[number];

export type FacetOption = { value: string; label: string };
