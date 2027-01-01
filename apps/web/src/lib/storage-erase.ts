import "server-only";

import { storage } from "@/lib/storage";

/**
 * Erasing a person's files happens under their row lock, so it may not go on for
 * ever. Each delete has its own limit in the storage adapter; this one stops new
 * ones from starting, which bounds the whole to the budget plus one such limit.
 */
export const ERASE_BUDGET_MS = 30_000;
const AT_ONCE = 20;

/**
 * False when a file could not be erased or time ran out. Running it again is
 * safe: a file that is already gone counts as erased.
 */
export async function eraseStoredFiles(
  keys: readonly string[],
  budgetMs = ERASE_BUDGET_MS,
): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  let complete = true;
  for (let start = 0; start < keys.length; start += AT_ONCE) {
    if (Date.now() >= deadline) return false;
    const results = await Promise.allSettled(
      keys.slice(start, start + AT_ONCE).map((key) => storage.delete(key)),
    );
    if (results.some((result) => result.status === "rejected")) complete = false;
  }
  return complete;
}
