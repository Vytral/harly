/** Each owner's oldest item, then each one's second, and so on. */
export function inTurns<T>(oldestFirst: readonly T[], ownerOf: (item: T) => string): T[] {
  const taken = new Map<string, number>();
  return oldestFirst
    .map((item) => {
      const owner = ownerOf(item);
      const turn = taken.get(owner) ?? 0;
      taken.set(owner, turn + 1);
      return { item, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ item }) => item);
}
