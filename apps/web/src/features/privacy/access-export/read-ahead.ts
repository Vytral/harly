/** Files read together at most, and the bytes they may hold between them. */
export const READS_AT_ONCE = 4;
export const READ_BUDGET = 32 * 1024 * 1024;
/** What a file whose size nobody recorded is assumed to weigh. */
const UNKNOWN_SIZE = 16 * 1024 * 1024;

/**
 * Loads a few items ahead of the one being used, and yields them in order. A
 * single item larger than the budget is loaded alone. `load` must not reject.
 */
export async function* readAhead<Item, Value>(
  items: readonly Item[],
  sizeOf: (item: Item) => number | null,
  load: (item: Item) => Promise<Value>,
): AsyncGenerator<[Item, Value]> {
  const loading: { item: Item; size: number; value: Promise<Value> }[] = [];
  let next = 0;
  let held = 0;
  while (next < items.length || loading.length > 0) {
    while (next < items.length && loading.length < READS_AT_ONCE) {
      const item = items[next]!;
      const size = sizeOf(item) ?? UNKNOWN_SIZE;
      if (loading.length > 0 && held + size > READ_BUDGET) break;
      loading.push({ item, size, value: load(item) });
      held += size;
      next += 1;
    }
    const first = loading.shift()!;
    yield [first.item, await first.value];
    held -= first.size;
  }
}
