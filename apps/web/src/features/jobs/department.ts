/**
 * Departments are free text on a job, so "Engineering" and "engineering" must
 * be treated as one. Everything that compares or lists departments goes
 * through these helpers. (A real departments table is a separate piece of work.)
 */

export function departmentKey(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/** Trim and collapse whitespace; the spelling itself is preserved. */
export function cleanDepartment(
  value: string | null | undefined,
): string | undefined {
  const cleaned = (value ?? "").trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned : undefined;
}

function startsCapitalised(value: string): boolean {
  const first = value.charAt(0);
  return first !== first.toLowerCase() && first === first.toUpperCase();
}

/**
 * One entry per case-insensitive department. The most used spelling wins; on a
 * tie the capitalised one, then the one that sorts first, so the suggestion is
 * stable.
 */
export function canonicalDepartments(
  values: ReadonlyArray<string | null | undefined>,
): string[] {
  const counts = new Map<string, Map<string, number>>();
  for (const raw of values) {
    const cleaned = cleanDepartment(raw);
    if (!cleaned) continue;
    const key = departmentKey(cleaned);
    const spellings = counts.get(key) ?? new Map<string, number>();
    spellings.set(cleaned, (spellings.get(cleaned) ?? 0) + 1);
    counts.set(key, spellings);
  }
  const result: string[] = [];
  for (const spellings of counts.values()) {
    const [best] = [...spellings.entries()].sort(
      (a, b) =>
        b[1] - a[1] ||
        Number(startsCapitalised(b[0])) - Number(startsCapitalised(a[0])) ||
        a[0].localeCompare(b[0]),
    );
    if (best) result.push(best[0]);
  }
  return result.sort((a, b) => a.localeCompare(b));
}

/**
 * When the typed value matches an existing department ignoring case, return the
 * existing spelling so a save does not create a near-duplicate.
 */
export function resolveCanonicalDepartment(
  value: string | null | undefined,
  existing: readonly string[],
): string | undefined {
  const cleaned = cleanDepartment(value);
  if (!cleaned) return undefined;
  const key = departmentKey(cleaned);
  return existing.find((candidate) => departmentKey(candidate) === key) ?? cleaned;
}
