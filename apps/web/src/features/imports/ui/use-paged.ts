"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Page<Row> = { success: true; rows: Row[]; nextCursor: number | null } | { success: false; error: string };

/** A keyset-paged list that starts over when `key` changes. */
export function usePaged<Row>(key: string, load: (cursor: number | null) => Promise<Page<Row>>, failed: string) {
  const [state, setState] = useState<{ key: string; rows: Row[]; cursor: number | null; error: string | null }>({
    key: "",
    rows: [],
    cursor: null,
    error: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const current = useRef(key);

  const fetchPage = useCallback(
    (cursor: number | null) => {
      const forKey = current.current;
      return loader
        .current(cursor)
        .catch(() => ({ success: false as const, error: failed }))
        .then((page) => {
          if (forKey !== current.current) return;
          setLoadingMore(false);
          setState((previous) =>
            page.success
              ? {
                  key: forKey,
                  rows: cursor === null ? page.rows : [...previous.rows, ...page.rows],
                  cursor: page.nextCursor,
                  error: null,
                }
              : { ...previous, key: forKey, error: page.error },
          );
        });
    },
    [failed],
  );

  useEffect(() => {
    current.current = key;
    void fetchPage(null);
  }, [key, fetchPage]);

  const stale = state.key !== key;
  return {
    rows: stale ? [] : state.rows,
    error: stale ? null : state.error,
    loading: loadingMore || stale,
    hasMore: !stale && state.cursor !== null,
    more: () => {
      setLoadingMore(true);
      void fetchPage(state.cursor);
    },
  };
}
