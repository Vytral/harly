import { stableJson } from "./snapshot";

/** What changed between two sets of criteria, matched by key. Pure. */

type Comparable = { key: string; label: string; importance: string; excluded: boolean; isKnockout: boolean };

export type CriteriaDiff<T extends Comparable> = {
  added: T[];
  removed: T[];
  changed: Array<{ key: string; before: T; after: T; fields: string[] }>;
  /** Keys whose must-have, "if not met" or disqualifier setting differs, added and removed ones included. */
  mustHaveChanged: string[];
};

const IGNORED = new Set(["position", "sourceProvenance", "key"]);

function gates(item: Comparable) {
  return `${item.importance === "required"}:${item.isKnockout}:${item.excluded}`;
}

export function diffCriteria<T extends Comparable>(before: T[], after: T[]): CriteriaDiff<T> {
  const previous = new Map(before.map((item) => [item.key, item]));
  const next = new Set(after.map((item) => item.key));
  const added = after.filter((item) => !previous.has(item.key));
  const removed = before.filter((item) => !next.has(item.key));
  const changed = after.flatMap((item) => {
    const old = previous.get(item.key);
    if (!old) return [];
    const names = new Set([...Object.keys(old), ...Object.keys(item)]);
    const fields = [...names].filter(
      (name) =>
        !IGNORED.has(name) &&
        stableJson(old[name as keyof T] ?? null) !== stableJson(item[name as keyof T] ?? null),
    );
    return fields.length > 0 ? [{ key: item.key, before: old, after: item, fields }] : [];
  });
  const required = (item: T) => item.importance === "required";
  return {
    added,
    removed,
    changed,
    mustHaveChanged: [
      ...added.filter(required).map((item) => item.key),
      ...removed.filter(required).map((item) => item.key),
      ...changed.filter((entry) => gates(entry.before) !== gates(entry.after)).map((entry) => entry.key),
    ],
  };
}
