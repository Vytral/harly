"use client";

import { useCallback, useEffect, useMemo, useRef, useTransition } from "react";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  DEFAULT_RESET_KEYS,
  activeFilters,
  readFilters,
  writeFilters,
  type FilterValue,
} from "./url-filters";

export type UrlFilters<K extends string> = {
  /** Every key is present; an unset filter is an empty array. */
  values: Record<K, string[]>;
  /** Applied values, oldest first: the last one is the one to suggest removing. */
  active: { key: K; value: string }[];
  set(key: K, value: FilterValue): void;
  clear(): void;
  /** Number of filtered keys, not counting `preserve`. */
  activeCount: number;
  /** True while the server renders the new result. */
  pending: boolean;
};

/**
 * Filter state that lives in the URL, so a filtered list can be shared and the
 * Back button restores it. Changes replace the history entry (no entry per
 * click) and drop `page` and `cursor`.
 */
export function useUrlFilters<K extends string>(
  keys: readonly K[],
  options: {
    /** Keys that `clear` keeps and `activeCount` ignores, such as the sort. */
    preserve?: readonly K[];
    resetKeys?: readonly string[];
  } = {},
): UrlFilters<K> {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const current = searchParams.toString();
  const [pending, startTransition] = useTransition();
  // Two changes before the router catches up must not overwrite each other.
  const queued = useRef<string | null>(null);
  useEffect(() => {
    queued.current = null;
  }, [current]);

  const { preserve = [], resetKeys = DEFAULT_RESET_KEYS } = options;

  const apply = useCallback(
    (changes: Record<string, FilterValue>) => {
      const base = new URLSearchParams(queued.current ?? current);
      const next = writeFilters(base, changes, resetKeys);
      if (next === base) return;
      const query = next.toString();
      queued.current = query;
      startTransition(() => {
        router.replace((query ? `${pathname}?${query}` : pathname) as Route, { scroll: false });
      });
    },
    [current, pathname, resetKeys, router],
  );

  const values = useMemo(() => readFilters(new URLSearchParams(current), keys), [current, keys]);
  const clearable = keys.filter((key) => !preserve.includes(key));

  return {
    values,
    active: activeFilters(new URLSearchParams(current), clearable),
    set: (key, value) => apply({ [key]: value }),
    clear: () => apply(Object.fromEntries(clearable.map((key) => [key, null]))),
    activeCount: clearable.filter((key) => values[key].length > 0).length,
    pending,
  };
}
