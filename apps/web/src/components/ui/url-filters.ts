/**
 * Filters as URL search params: the pure half of `useUrlFilters`, usable on the
 * server. A multi-value filter repeats its key (`?stage=a&stage=b`), so values
 * may contain any character, and the order of the params is the order the
 * filters were added.
 */

/** Params that point into the previous result set and die with any filter change. */
export const DEFAULT_RESET_KEYS = ["page", "cursor"] as const;

export type FilterValue = string | readonly string[] | null | undefined;

export function filterValues(value: FilterValue): string[] {
  if (value === null || value === undefined) return [];
  const list = typeof value === "string" ? [value] : value;
  return [...new Set(list.filter((item) => item !== ""))];
}

export function readFilters<K extends string>(
  params: URLSearchParams,
  keys: readonly K[],
): Record<K, string[]> {
  return Object.fromEntries(keys.map((key) => [key, filterValues(params.getAll(key))])) as Record<K, string[]>;
}

/** Applied filter values, oldest first. */
export function activeFilters<K extends string>(
  params: URLSearchParams,
  keys: readonly K[],
): { key: K; value: string }[] {
  const wanted = new Set<string>(keys);
  return [...params.entries()]
    .filter(([key, value]) => wanted.has(key) && value !== "")
    .map(([key, value]) => ({ key: key as K, value }));
}

/**
 * The params after setting `changes`. Unknown params are kept, values that stay
 * keep their position and new ones go last. Returns `params` itself when nothing
 * changes, so callers can skip the navigation.
 */
export function writeFilters(
  params: URLSearchParams,
  changes: Readonly<Record<string, FilterValue>>,
  resetKeys: readonly string[] = DEFAULT_RESET_KEYS,
): URLSearchParams {
  const wanted = new Map(Object.entries(changes).map(([key, value]) => [key, filterValues(value)]));
  const unchanged = [...wanted].every(([key, values]) => {
    const current = filterValues(params.getAll(key));
    return current.length === values.length && values.every((value) => current.includes(value));
  });
  if (unchanged) return params;

  const next = new URLSearchParams();
  const kept = new Map<string, Set<string>>();
  for (const [key, value] of params.entries()) {
    const values = wanted.get(key);
    if (!values) {
      if (!resetKeys.includes(key)) next.append(key, value);
      continue;
    }
    const seen = kept.get(key) ?? new Set<string>();
    if (values.includes(value) && !seen.has(value)) next.append(key, value);
    kept.set(key, seen.add(value));
  }
  for (const [key, values] of wanted) {
    for (const value of values) {
      if (!kept.get(key)?.has(value)) next.append(key, value);
    }
  }
  return next;
}
