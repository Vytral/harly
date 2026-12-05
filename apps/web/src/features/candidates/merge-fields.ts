/**
 * Profile fields when two candidates merge. Pure and client-safe: the preview
 * dialog and the merge service use the same rules.
 *
 * The survivor ("keep") is the candidate that remains; the duplicate ("merge")
 * is folded into it. A field where only one side has a value takes that value.
 * A field where both have different values is a conflict and the person
 * merging picks a side, defaulting to the survivor. Skills are combined.
 */

export const TEXT_MERGE_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "address",
  "location",
  "linkedinUrl",
  "githubUrl",
  "websiteUrl",
  "avatarUrl",
  "headline",
  "summary",
  "timezone",
  "preferredEmailLocale",
] as const;

export const MERGE_FIELDS = [
  ...TEXT_MERGE_FIELDS,
  "experienceYears",
  "educationEntries",
  "experienceEntries",
] as const;

export type MergeFieldKey = (typeof MERGE_FIELDS)[number];
export type MergeSide = "keep" | "merge";
export type MergeFieldChoices = Partial<Record<MergeFieldKey, MergeSide>>;

export type MergeProfile = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  address: string | null;
  location: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  avatarUrl: string | null;
  headline: string | null;
  summary: string | null;
  timezone: string | null;
  preferredEmailLocale: string | null;
  experienceYears: number | null;
  skills: unknown;
  educationEntries: unknown;
  experienceEntries: unknown;
};

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function same(key: MergeFieldKey, a: unknown, b: unknown): boolean {
  if (typeof a === "string" && typeof b === "string") {
    const normalise = (value: string) =>
      key === "email" ? value.trim().toLowerCase() : value.trim();
    return normalise(a) === normalise(b);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Fields where both candidates have a value and the values differ. */
export function conflictingFields(
  keep: MergeProfile,
  merge: MergeProfile,
): MergeFieldKey[] {
  return MERGE_FIELDS.filter((key) => {
    const a = keep[key];
    const b = merge[key];
    return !isEmpty(a) && !isEmpty(b) && !same(key, a, b);
  });
}

/** The profile the survivor ends up with. */
export function resolveMergedProfile(
  keep: MergeProfile,
  merge: MergeProfile,
  choices: MergeFieldChoices = {},
): Pick<MergeProfile, MergeFieldKey | "skills"> {
  const conflicts = new Set(conflictingFields(keep, merge));
  const resolved: Record<string, unknown> = {};
  for (const key of MERGE_FIELDS) {
    if (conflicts.has(key)) {
      resolved[key] = choices[key] === "merge" ? merge[key] : keep[key];
    } else {
      resolved[key] = isEmpty(keep[key]) ? merge[key] : keep[key];
    }
  }
  resolved.skills = mergeSkills(keep.skills, merge.skills);
  return resolved as Pick<MergeProfile, MergeFieldKey | "skills">;
}

/** Union of both skill lists, case-insensitive, survivor's spelling and order first. */
export function mergeSkills(keep: unknown, merge: unknown): unknown[] {
  const result: unknown[] = [];
  const seen = new Set<string>();
  for (const skill of [
    ...(Array.isArray(keep) ? keep : []),
    ...(Array.isArray(merge) ? merge : []),
  ]) {
    const key = typeof skill === "string" ? skill.trim().toLowerCase() : JSON.stringify(skill);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(skill);
  }
  return result;
}
