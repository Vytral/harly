"use client";

import { useShortcut } from "./useShortcut";

/** Where j (+1) or k (-1) lands; -1 means no row yet. */
export function nextListIndex(index: number, step: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (index < 0) return 0;
  return Math.min(count - 1, Math.max(0, index + step));
}

/** j/k move, o opens, x selects, in whatever list the caller renders. */
export function useListShortcuts({
  count,
  index,
  setIndex,
  onOpen,
  onToggle,
  enabled = true,
}: {
  count: number;
  index: number;
  setIndex(i: number): void;
  onOpen(i: number): void;
  onToggle?(i: number): void;
  enabled?: boolean;
}): void {
  const active = enabled && count > 0;
  const onRow = index >= 0 && index < count;
  useShortcut("list.next", () => setIndex(nextListIndex(index, 1, count)), { enabled: active });
  useShortcut("list.prev", () => setIndex(nextListIndex(index, -1, count)), { enabled: active });
  useShortcut("list.open", () => onOpen(index), { enabled: active && onRow });
  useShortcut("list.select", () => onToggle?.(index), { enabled: active && onRow && onToggle !== undefined });
}
