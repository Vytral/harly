/**
 * Small-group suppression for the evaluation report. Counts are of people, and
 * a number that says something about fewer than `MIN_GROUP` of them is not
 * returned, nor is one from which it could be subtracted.
 */
export const MIN_GROUP = 5;

/**
 * Cells that add up to a total the reader knows. Cells of 1 to 4 people are
 * hidden, and then as many more as it takes for the hidden ones not to be
 * worked out from what is left.
 */
export function suppressPartition(counts: readonly number[]): (number | null)[] {
  const hidden = new Set(counts.flatMap((count, index) => (count > 0 && count < MIN_GROUP ? [index] : [])));
  const determined = () => {
    if (hidden.size === 0) return false;
    const values = [...hidden].map((index) => counts[index]!);
    const sum = values.reduce((total, value) => total + value, 0);
    // One hidden cell is the total minus the rest. Several small ones are still
    // forced when their sum only fits all ones or all fours.
    if (values.length < 2 || sum < MIN_GROUP) return true;
    return values.every((value) => value < MIN_GROUP)
      && (sum <= values.length || sum >= values.length * (MIN_GROUP - 1));
  };
  while (determined()) {
    const next = counts
      .map((count, index) => ({ count, index }))
      .filter((cell) => cell.count > 0 && !hidden.has(cell.index))
      .sort((a, b) => a.count - b.count)[0];
    if (!next) return counts.map((count) => (count > 0 ? null : 0));
    hidden.add(next.index);
  }
  return counts.map((count, index) => (hidden.has(index) ? null : count));
}

/**
 * A percentage of `yes` among `yes + no`, or null when either side is a group
 * of 1 to 4 people, or nobody is there to count. `yesPeople` and `noPeople` are
 * who the two sides are about when a person counts more than once.
 */
export function suppressedShare(
  yes: number,
  no: number,
  people: { yes: number; no: number } = { yes, no },
): number | null {
  if (people.yes + people.no < MIN_GROUP) return null;
  if ((people.yes > 0 && people.yes < MIN_GROUP) || (people.no > 0 && people.no < MIN_GROUP)) return null;
  return yes + no > 0 ? Math.round((yes * 100) / (yes + no)) : null;
}
