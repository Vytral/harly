/**
 * Adds a "load more" page to the rows on screen. Nobody appears twice, rows
 * already shown are refreshed where they are, and people touched since the list
 * was opened who were not shown yet go on top, where the order now has them.
 */
export function mergeRows<Row extends { id: string }>(
  shown: readonly Row[],
  moved: readonly Row[],
  next: readonly Row[],
): Row[] {
  const fresh = new Map([...next, ...moved].map((row) => [row.id, row]));
  const seen = new Set(shown.map((row) => row.id));
  const added = (rows: readonly Row[]) =>
    rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
  const top = added(moved);
  return [...top, ...shown.map((row) => fresh.get(row.id) ?? row), ...added(next)];
}
