/** The outcome of a bulk operation. Safe to import on the server. */
import type { Route } from "next";

export type BulkItemResult = {
  id: string;
  /** Empty for a record outside the caller's scope: it is never named. */
  label: string;
  status: "done" | "skipped" | "failed";
  /** Translated on the server. */
  reason?: string;
  href?: Route;
};

export type BulkResult = {
  requested: number;
  /** May omit `done` rows on large runs; `counts` is authoritative. */
  items: BulkItemResult[];
  counts: Record<BulkItemResult["status"], number>;
};

export function bulkResult(items: BulkItemResult[], requested = items.length): BulkResult {
  const counts = { done: 0, skipped: 0, failed: 0 };
  for (const item of items) counts[item.status] += 1;
  return { requested, items, counts };
}

export function isCompleteSuccess(result: BulkResult): boolean {
  return result.counts.failed === 0 && result.counts.skipped === 0 && result.counts.done >= result.requested;
}

export function bulkIds(result: BulkResult, ...statuses: BulkItemResult["status"][]): string[] {
  return result.items.filter((item) => statuses.includes(item.status)).map((item) => item.id);
}
