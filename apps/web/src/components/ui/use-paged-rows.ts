"use client";

import { useEffect, useEffectEvent, useState, useTransition } from "react";

import { toast } from "@/lib/notification-island/toast";

type Page<Row> = { rows: Row[]; nextCursor: string | null };

/** The most rows one request reads again after an action. */
const MAX_REREAD = 500;

/**
 * Keyset-paged rows. The first page comes from the server render; "load more"
 * appends to it. A new filter starts over, a refresh after an action reads the
 * loaded rows again.
 */
export function usePagedRows<Row>(
  first: Page<Row>,
  search: string,
  {
    load,
    rowId,
    couldNotLoad,
  }: {
    load(input: { search: string; cursor?: string; limit?: number }): Promise<Page<Row>>;
    rowId(row: Row): string;
    couldNotLoad: string;
  },
) {
  const fresh = () => ({ source: first, search, rows: first.rows, cursor: first.nextCursor, stale: 0 });
  const [state, setState] = useState(fresh);
  if (state.source !== first) {
    setState(
      state.search === search && state.rows.length > first.rows.length
        ? { ...state, source: first, stale: state.rows.length }
        : fresh(),
    );
  }
  const [loading, startLoading] = useTransition();

  function read(cursor: string | undefined, limit?: number) {
    startLoading(async () => {
      try {
        const page = await load({ search, cursor, limit });
        setState((current) => {
          if (current.search !== search) return current;
          const before = cursor ? current.rows : [];
          const seen = new Set(before.map(rowId));
          return {
            ...current,
            rows: [...before, ...page.rows.filter((row) => !seen.has(rowId(row)))],
            cursor: page.nextCursor,
            stale: 0,
          };
        });
      } catch {
        toast.error(couldNotLoad);
      }
    });
  }

  const reread = useEffectEvent(() => {
    if (state.stale) read(undefined, Math.min(state.stale, MAX_REREAD));
  });
  useEffect(() => reread(), [state.source]);

  return {
    rows: state.rows,
    hasMore: state.cursor !== null,
    loading,
    loadMore: () => (state.cursor ? read(state.cursor) : undefined),
  };
}
